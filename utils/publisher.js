const fs = require("fs");
const cloudinary = require("./cloudinary");
const postReelToFacebook = require("./facebook");
const postToInstagram = require("./instagram");
const { generateQuoteReel, REEL_DURATION_SECONDS } = require("./reelGenerator");
const storage = require("./storage");
const quoteService = require("./quoteService");
const researchService = require("./researchService");

let isPublishingMutex = false;

/**
 * Acquire publishing lock
 */
function acquireLock() {
  if (isPublishingMutex) {
    return false;
  }
  isPublishingMutex = true;
  return true;
}

function isLockBusy() {
  return isPublishingMutex;
}

function isInstagramEnabled() {
  return Boolean(postToInstagram.INSTAGRAM_CONFIG && postToInstagram.INSTAGRAM_CONFIG.ENABLED);
}

/**
 * Uploads the 9:16 PNG thumbnail (for dashboard Post History) and the 9:16 MP4 video
 * to Cloudinary so Facebook (and Instagram when enabled) can pull the video via public HTTPS URL.
 */
async function uploadMediaAssetsToCloudinary({
  imagePath,
  videoPath,
  existingImageUrl = null,
  existingImagePublicId = null,
}) {
  const imgPromise = existingImageUrl
    ? Promise.resolve({ secure_url: existingImageUrl, public_id: existingImagePublicId })
    : cloudinary.uploader.upload(imagePath, {
        folder: "everytime-winning-quotes",
        resource_type: "image",
      });

  const vidPromise = cloudinary.uploader.upload(videoPath, {
    folder: "everytime-winning-reels",
    resource_type: "video",
  });

  const [imgUploadResult, videoUploadResult] = await Promise.all([imgPromise, vidPromise]);

  return {
    imageUrl: imgUploadResult.secure_url,
    cloudinaryPublicId: imgUploadResult.public_id,
    videoUrl: videoUploadResult.secure_url,
    cloudinaryVideoPublicId: videoUploadResult.public_id,
  };
}

/**
 * Deletes temporary Cloudinary Reel video right after publishing finishes to save Cloudinary storage.
 * Keeps the lightweight PNG thumbnail for Post History display.
 */
async function cleanupCloudinaryVideo(postId, videoPublicId) {
  if (!videoPublicId) return;

  try {
    const res = await cloudinary.uploader.destroy(videoPublicId, {
      resource_type: "video",
      invalidate: true,
    });
    console.log(`[Publisher] 🧹 Auto-deleted Cloudinary video '${videoPublicId}' (result: ${res?.result || "ok"})`);
    if (postId) {
      storage.updatePost(postId, {
        videoUrl: null,
        cloudinaryVideoPublicId: null,
      });
    }
  } catch (cleanupErr) {
    console.warn(`[Publisher] Could not delete Cloudinary video '${videoPublicId}':`, cleanupErr.message);
  }
}

/**
 * Builds targeted Reels caption with optional author attribution & theme hashtags.
 * Preserves user-written quotes verbatim without extra hashtags.
 */
function buildReelCaption(quoteText, author = null, theme = null, source = "research") {
  if (source === "user_written" && !author) {
    return quoteText;
  }

  const themeHashtags = [];
  if (theme) {
    const cleanTag = theme
      .replace(/&/g, "")
      .replace(/[^a-zA-Z0-9\s]/g, "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join("");
    if (cleanTag) themeHashtags.push(`#${cleanTag}`);
  }

  const authorTag = author
    ? `#${author.replace(/[^a-zA-Z0-9]/g, "")}`
    : null;

  const tags = Array.from(
    new Set(["#EverytimeWinning", "#Reels", "#Philosophy", "#Wisdom", ...themeHashtags, ...(authorTag ? [authorTag] : [])])
  ).join(" ");

  if (author) {
    return `${quoteText}\n\n— ${author}\n\n${tags}`;
  }
  return `${quoteText}\n\n${tags}`;
}

/**
 * Release publishing lock
 */
function releaseLock() {
  isPublishingMutex = false;
}

/**
 * Publishes a quote to Facebook Page "Everytime Winning"
 *
 * @param {object} params
 * @param {string} params.quoteText - The exact quote to publish
 * @param {string} [params.author] - Author of the quote (for research quotes)
 * @param {string} params.source - 'research' | 'manual_ai' | 'user_written' | 'automatic'
 * @param {string} [params.quoteId] - ID of the quote record if already generated
 * @param {string} [params.scheduledSlot] - Slot identifier (e.g. '2026-11-22_09:30')
 * @param {string} [params.scheduledTime] - Human readable scheduled time
 * @param {string} [params.theme] - Philosophical theme
 * @param {object} [params.researchMeta] - Metadata for research-found quotes
 * @returns {Promise<object>} The published post record
 */
async function publishQuote({
  quoteText,
  author = null,
  source,
  quoteId = null,
  scheduledSlot = null,
  scheduledTime = null,
  theme = null,
  researchMeta = null,
  onProgress = null,
}) {
  const report = (msg) => {
    if (typeof onProgress === "function") {
      try { onProgress(msg); } catch (_) {}
    }
  };
  if (!quoteText || !quoteText.trim()) {
    throw new Error("Quote text cannot be empty.");
  }

  const cleanQuote = quoteText.trim();
  const cleanAuthor = author ? author.trim() : null;

  // Final Defensive Quality Check: Research/Automatic quotes MUST be strictly English & free of metadata
  if (source === "research" || source === "automatic") {
    const val = researchService.validateEnglishQuotation(cleanQuote);
    if (!val.valid) {
      throw new Error(`[Publisher Rejected] Quote failed English & quality validation: ${val.reason}`);
    }
  }

  // If user-written quote and no quote record exists, save it now with embedding
  let quoteRecordId = quoteId;
  if (!quoteRecordId) {
    let embedding = null;
    try {
      embedding = await quoteService.getEmbedding(cleanQuote);
    } catch (_) { }

    const qRec = storage.addQuote({
      text: cleanQuote,
      author: cleanAuthor,
      theme: source === "user_written" ? "User Written" : theme || "Philosophy and wisdom",
      source,
      status: "accepted",
      embedding,
    });
    quoteRecordId = qRec.id;
  }

  // Create initial post history record
  const post = storage.addPost({
    quoteId: quoteRecordId,
    quoteText: cleanQuote,
    author: cleanAuthor,
    citation: researchMeta ? researchMeta.citation : null,
    theme: theme || (researchMeta ? researchMeta.theme : null),
    sourceSite: researchMeta ? researchMeta.sourceSite : null,
    sourceUrl: researchMeta ? researchMeta.sourceUrl : null,
    verificationStatus: researchMeta ? researchMeta.verificationStatus : null,
    discoveredAt: researchMeta ? researchMeta.discoveredAt : null,
    source,
    mediaType: "reel",
    aspectRatio: "9:16",
    durationSeconds: REEL_DURATION_SECONDS,
    status: "processing",
    scheduledSlot,
    scheduledTime,
  });

  let tempImagePath = null;
  let tempVideoPath = null;
  let cloudinaryUrl = null;
  let cloudinaryPublicId = null;
  let cloudinaryVideoUrl = null;
  let cloudinaryVideoPublicId = null;

  try {
    console.log(`[Publisher] Starting 9:16 ${REEL_DURATION_SECONDS}s Reel job for post #${post.id} (Source: ${source}, Author: ${cleanAuthor || "N/A"})...`);
    report(`Encoding 9:16 ${REEL_DURATION_SECONDS}s silent Reel video...`);

    // Step 1: Generate 9:16 (1080x1920) centered quote frame + 5s silent MP4 Reel
    const reelResult = await generateQuoteReel({
      quoteText: cleanQuote,
      author: cleanAuthor,
      id: post.id,
    });
    tempImagePath = reelResult.imagePath;
    tempVideoPath = reelResult.videoPath;
    console.log(`[Publisher] ✅ 9:16 ${REEL_DURATION_SECONDS}s Reel generated at: ${tempVideoPath}`);

    // Step 2: Upload 9:16 PNG thumbnail & MP4 Reel video to Cloudinary
    const igEnabled = isInstagramEnabled();
    report("Uploading 9:16 Reel to Cloudinary...");
    console.log("[Publisher] Uploading 9:16 PNG thumbnail & MP4 Reel video to Cloudinary...");

    const mediaUpload = await uploadMediaAssetsToCloudinary({
      imagePath: tempImagePath,
      videoPath: tempVideoPath,
    });

    cloudinaryUrl = mediaUpload.imageUrl;
    cloudinaryPublicId = mediaUpload.cloudinaryPublicId;
    cloudinaryVideoUrl = mediaUpload.videoUrl;
    cloudinaryVideoPublicId = mediaUpload.cloudinaryVideoPublicId;
    console.log(`[Publisher] ✅ Cloudinary Reel video upload complete: ${cloudinaryVideoUrl}`);

    // Save Cloudinary URLs in post record immediately
    storage.updatePost(post.id, {
      imageUrl: cloudinaryUrl,
      cloudinaryPublicId: cloudinaryPublicId,
      videoUrl: cloudinaryVideoUrl,
      cloudinaryVideoPublicId: cloudinaryVideoPublicId,
      mediaType: "reel",
      aspectRatio: "9:16",
      durationSeconds: REEL_DURATION_SECONDS,
    });

    // Step 3: Upload silent Reel to Facebook Page "Everytime Winning" FROM Cloudinary URL via Graph API /video_reels
    report("Uploading Reel from Cloudinary to Facebook Page...");
    console.log(`[Publisher] Uploading ${REEL_DURATION_SECONDS}s silent Reel from Cloudinary URL to Facebook Page 'Everytime Winning'...`);
    const fbCaption = buildReelCaption(cleanQuote, cleanAuthor, theme || (researchMeta && researchMeta.theme), source);
    const fbResult = await postReelToFacebook(cloudinaryVideoUrl, fbCaption);
    console.log(`[Publisher] ✅ Facebook Reel published successfully! Reel ID: ${fbResult.id || fbResult.post_id}`);

    // Step 4: Instagram Integration (runs when INSTAGRAM_CONFIG.ENABLED = true)
    if (igEnabled && cloudinaryVideoUrl) {
      report("Publishing Reel from Cloudinary to Instagram...");
      await postToInstagram(cloudinaryVideoUrl, fbCaption, { isVideo: true });
    }

    // Step 5: Mark Post as Published
    const publishedAt = new Date().toISOString();
    const updatedPost = storage.updatePost(post.id, {
      status: "published",
      facebookPostId: fbResult.post_id || fbResult.id,
      mediaType: "reel",
      publishedAt,
      errorMessage: null,
    });

    // Update Quote status
    if (quoteRecordId) {
      storage.updateQuote(quoteRecordId, { status: "published" });
    }

    // Update Scheduler stats
    storage.updateSchedulerState({ lastSuccessPostId: post.id });

    return updatedPost;
  } catch (err) {
    const errorMsg = err.message || "Unknown error during Reel publishing.";
    console.error(`[Publisher] ❌ Reel publishing failed for post #${post.id}:`, errorMsg);

    // Mark post as failed
    storage.updatePost(post.id, {
      status: "failed",
      errorMessage: errorMsg,
      imageUrl: cloudinaryUrl || null,
      cloudinaryPublicId: cloudinaryPublicId || null,
      videoUrl: cloudinaryVideoUrl || null,
      cloudinaryVideoPublicId: cloudinaryVideoPublicId || null,
    });

    // Update Quote status if needed
    if (quoteRecordId) {
      storage.updateQuote(quoteRecordId, { status: "failed" });
    }

    // Update Scheduler stats
    storage.updateSchedulerState({ lastFailPostId: post.id });

    throw err;
  } finally {
    // Auto-delete temporary Cloudinary MP4 video after publishing completes/fails to free storage
    await cleanupCloudinaryVideo(post.id, cloudinaryVideoPublicId);

    // Clean up local temp frame and MP4 files
    [tempImagePath, tempVideoPath].forEach((filePath) => {
      if (filePath && fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
          console.log(`[Publisher] Cleaned up temp file: ${filePath}`);
        } catch (cleanupErr) {
          console.warn("[Publisher] Could not remove temp file:", cleanupErr.message);
        }
      }
    });
  }
}

/**
 * Retries a failed Reel post safely without creating duplicates
 */
async function retryPost(postId, onProgress = null) {
  const post = storage.getPostById(postId);
  if (!post) {
    throw new Error(`Post #${postId} not found.`);
  }

  if (post.status === "published") {
    throw new Error(`Post #${postId} is already published.`);
  }

  if (post.status === "processing") {
    throw new Error(`Post #${postId} is currently processing.`);
  }

  if (!acquireLock()) {
    throw new Error("Another publishing job is currently active. Please wait a moment.");
  }

  let tempImagePath = null;
  let tempVideoPath = null;
  let cloudinaryVideoPublicId = null;

  try {
    console.log(`[Publisher] Retrying failed Reel #${postId} (Attempt #${(post.retryCount || 0) + 1})...`);

    storage.updatePost(postId, {
      status: "processing",
      errorMessage: null,
      retryCount: (post.retryCount || 0) + 1,
    });

    const igEnabled = isInstagramEnabled();

    // Generate 9:16 5s Reel locally so we can upload directly to Facebook Graph API
    const reelResult = await generateQuoteReel({
      quoteText: post.quoteText,
      author: post.author || null,
      id: `retry_${post.id}`,
    });
    tempImagePath = reelResult.imagePath;
    tempVideoPath = reelResult.videoPath;

    // Upload thumbnail (if missing) & fresh MP4 Reel video to Cloudinary for remote Graph API pull
    const mediaUpload = await uploadMediaAssetsToCloudinary({
      imagePath: tempImagePath,
      videoPath: tempVideoPath,
      existingImageUrl: post.imageUrl,
      existingImagePublicId: post.cloudinaryPublicId,
    });

    const videoUrl = mediaUpload.videoUrl;
    cloudinaryVideoPublicId = mediaUpload.cloudinaryVideoPublicId;

    storage.updatePost(postId, {
      imageUrl: mediaUpload.imageUrl,
      cloudinaryPublicId: mediaUpload.cloudinaryPublicId,
      videoUrl,
      cloudinaryVideoPublicId,
      mediaType: "reel",
      aspectRatio: "9:16",
      durationSeconds: REEL_DURATION_SECONDS,
    });

    const fbCaption = buildReelCaption(post.quoteText, post.author, post.theme, post.source);

    // Publish to Facebook Reels from Cloudinary URL
    const fbResult = await postReelToFacebook(videoUrl, fbCaption);

    if (igEnabled && videoUrl) {
      await postToInstagram(videoUrl, fbCaption, { isVideo: true });
    }

    const updatedPost = storage.updatePost(postId, {
      status: "published",
      facebookPostId: fbResult.post_id || fbResult.id,
      mediaType: "reel",
      publishedAt: new Date().toISOString(),
      errorMessage: null,
    });

    if (post.quoteId) {
      storage.updateQuote(post.quoteId, { status: "published" });
    }

    storage.updateSchedulerState({ lastSuccessPostId: postId });
    return updatedPost;
  } catch (err) {
    storage.updatePost(postId, {
      status: "failed",
      errorMessage: err.message,
    });
    storage.updateSchedulerState({ lastFailPostId: postId });
    throw err;
  } finally {
    await cleanupCloudinaryVideo(postId, cloudinaryVideoPublicId);

    [tempImagePath, tempVideoPath].forEach((filePath) => {
      if (filePath && fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch (_) { }
      }
    });
    releaseLock();
  }
}

/**
 * Unified entry point for Button B: Generate & Publish
 */
async function generateAndPublishQuote(preferredTheme = null, onProgress = null) {
  if (!acquireLock()) {
    throw new Error("Another publishing job is already in progress. Please wait a moment.");
  }

  try {
    if (typeof onProgress === "function") onProgress("1/4 Generating unique simple-English quote...");
    // 1. Generate unique quote
    const { quote, theme, quoteRecord } = await quoteService.generateUniqueQuote(
      preferredTheme,
      "manual_ai"
    );

    // 2. Publish quote
    const post = await publishQuote({
      quoteText: quote,
      source: "manual_ai",
      theme: theme,
      quoteId: quoteRecord.id,
      onProgress,
    });

    return post;
  } finally {
    releaseLock();
  }
}

/**
 * Unified entry point for Button A: Publish My Quote
 */
async function publishUserQuote(quoteText, onProgress = null) {
  if (!quoteText || !quoteText.trim()) {
    throw new Error("Please enter a quote before publishing.");
  }

  if (!acquireLock()) {
    throw new Error("Another publishing job is already in progress. Please wait a moment.");
  }

  try {
    const post = await publishQuote({
      quoteText: quoteText.trim(),
      source: "user_written",
      onProgress,
    });

    return post;
  } finally {
    releaseLock();
  }
}

/**
 * Unified entry point for Manual Action: Find From Internet & Publish Now
 * Searches Wikiquote, Goodreads & Canonical Archives, verifies attribution,
 * checks permanent duplicate engine, renders branded card with author,
 * and publishes immediately to Facebook Page "Everytime Winning".
 * Strictly NO AI hallucination or fabricated quotes.
 *
 * @param {string} [preferredTheme] - Optional user-selected theme
 * @returns {Promise<object>} The published post record
 */
async function findFromInternetAndPublish(preferredTheme = null, onProgress = null) {
  if (!acquireLock()) {
    throw new Error("Another publishing job is currently in progress. Please wait a moment.");
  }

  try {
    console.log(`[Publisher] 🌐 'Find From Internet & Publish Now' triggered (Theme: ${preferredTheme || "Auto-Rotate"})...`);
    if (typeof onProgress === "function") onProgress("1/4 Searching Wikiquote, Animechan & quote sites...");

    // 1. Search internet and verify authentic quote
    const researchResult = await researchService.findAndVerifyResearchQuote(preferredTheme);
    if (!researchResult || !researchResult.quote) {
      throw new Error("Unable to retrieve an authentic verified quote from internet sources.");
    }

    if (typeof onProgress === "function") onProgress(`2/4 Quote verified! Creating 9:16 ${REEL_DURATION_SECONDS}s silent Reel...`);
    const { quote, author, theme, quoteRecord, researchMeta } = researchResult;

    // 2. Publish to Facebook immediately
    const post = await publishQuote({
      quoteText: quote,
      author: author,
      source: "research",
      theme: theme,
      quoteId: quoteRecord.id,
      researchMeta: researchMeta,
      onProgress,
    });

    console.log(`[Publisher] ✅ 'Find From Internet & Publish Now' completed successfully! Post #${post.id}`);
    return post;
  } finally {
    releaseLock();
  }
}

module.exports = {
  publishQuote,
  retryPost,
  generateAndPublishQuote,
  publishUserQuote,
  findFromInternetAndPublish,
  acquireLock,
  releaseLock,
  isLockBusy,
};
