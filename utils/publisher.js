const fs = require("fs");
const path = require("path");
const cloudinary = require("./cloudinary");
const postToFacebook = require("./facebook");
const postToInstagram = require("./instagram");
const { generateQuoteImage } = require("./imageGenerator");
const storage = require("./storage");
const quoteService = require("./quoteService");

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
 * @param {string} params.source - 'automatic' | 'manual_ai' | 'user_written'
 * @param {string} [params.quoteId] - ID of the quote record if already generated
 * @param {string} [params.scheduledSlot] - Slot identifier (e.g. '2026-11-22_09:30')
 * @param {string} [params.scheduledTime] - Human readable scheduled time
 * @returns {Promise<object>} The published post record
 */
async function publishQuote({ quoteText, source, quoteId = null, scheduledSlot = null, scheduledTime = null }) {
  if (!quoteText || !quoteText.trim()) {
    throw new Error("Quote text cannot be empty.");
  }

  const cleanQuote = quoteText.trim();

  // If user-written quote and no quote record exists, save it now with embedding
  let quoteRecordId = quoteId;
  if (!quoteRecordId) {
    let embedding = null;
    try {
      embedding = await quoteService.getEmbedding(cleanQuote);
    } catch (_) {}

    const qRec = storage.addQuote({
      text: cleanQuote,
      theme: source === "user_written" ? "User Written" : "Philosophy and wisdom",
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
    source,
    status: "processing",
    scheduledSlot,
    scheduledTime,
  });

  let tempImagePath = null;
  let cloudinaryUrl = null;
  let cloudinaryPublicId = null;

  try {
    console.log(`[Publisher] Starting publish job for post #${post.id} (Source: ${source})...`);

    // Step 1: Generate Image
    const tempFile = path.join(__dirname, "..", "reels", `quote_${post.id}.png`);
    const genResult = await generateQuoteImage(cleanQuote, tempFile);
    tempImagePath = genResult.filePath;
    console.log(`[Publisher] ✅ Image generated at: ${tempImagePath}`);

    // Step 2: Upload to Cloudinary
    console.log("[Publisher] Uploading image to Cloudinary...");
    const uploadResult = await cloudinary.uploader.upload(tempImagePath, {
      folder: "everytime-winning-quotes",
      resource_type: "image",
    });

    cloudinaryUrl = uploadResult.secure_url;
    cloudinaryPublicId = uploadResult.public_id;
    console.log(`[Publisher] ✅ Cloudinary upload complete: ${cloudinaryUrl}`);

    // Save Cloudinary URL in post record immediately
    storage.updatePost(post.id, {
      imageUrl: cloudinaryUrl,
      cloudinaryPublicId: cloudinaryPublicId,
    });

    // Step 3: Publish to Facebook Page "Everytime Winning"
    console.log("[Publisher] Publishing photo to Facebook Page 'Everytime Winning'...");
    const fbResult = await postToFacebook(cloudinaryUrl, cleanQuote);
    console.log(`[Publisher] ✅ Facebook published successfully! Post ID: ${fbResult.id || fbResult.post_id}`);

    // Step 4: Instagram Integration (Temporarily disabled per requirement #9)
    // Preserved for future use:
    // await postToInstagram(cloudinaryUrl, cleanQuote);

    // Step 5: Mark Post as Published
    const publishedAt = new Date().toISOString();
    const updatedPost = storage.updatePost(post.id, {
      status: "published",
      facebookPostId: fbResult.post_id || fbResult.id,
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
    const errorMsg = err.message || "Unknown error during publishing.";
    console.error(`[Publisher] ❌ Publishing failed for post #${post.id}:`, errorMsg);

    // Mark post as failed
    const failedPost = storage.updatePost(post.id, {
      status: "failed",
      errorMessage: errorMsg,
      imageUrl: cloudinaryUrl || null,
      cloudinaryPublicId: cloudinaryPublicId || null,
    });

    // Update Quote status if needed
    if (quoteRecordId) {
      storage.updateQuote(quoteRecordId, { status: "failed" });
    }

    // Update Scheduler stats
    storage.updateSchedulerState({ lastFailPostId: post.id });

    throw err;
  } finally {
    // Clean up local temp image file
    if (tempImagePath && fs.existsSync(tempImagePath)) {
      try {
        fs.unlinkSync(tempImagePath);
        console.log(`[Publisher] Cleaned up temp image: ${tempImagePath}`);
      } catch (cleanupErr) {
        console.warn("[Publisher] Could not remove temp file:", cleanupErr.message);
      }
    }
  }
}

/**
 * Retries a failed post safely without creating duplicates
 */
async function retryPost(postId) {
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

  try {
    console.log(`[Publisher] Retrying failed post #${postId} (Attempt #${post.retryCount + 1})...`);

    storage.updatePost(postId, {
      status: "processing",
      errorMessage: null,
      retryCount: (post.retryCount || 0) + 1,
    });

    let imageUrl = post.imageUrl;

    // If Cloudinary image doesn't exist, regenerate and upload
    if (!imageUrl) {
      const tempFile = path.join(__dirname, "..", "reels", `retry_${post.id}.png`);
      await generateQuoteImage(post.quoteText, tempFile);

      const uploadResult = await cloudinary.uploader.upload(tempFile, {
        folder: "everytime-winning-quotes",
        resource_type: "image",
      });

      imageUrl = uploadResult.secure_url;
      storage.updatePost(postId, {
        imageUrl,
        cloudinaryPublicId: uploadResult.public_id,
      });

      if (fs.existsSync(tempFile)) {
        try { fs.unlinkSync(tempFile); } catch (_) {}
      }
    }

    // Publish to Facebook
    const fbResult = await postToFacebook(imageUrl, post.quoteText);

    const updatedPost = storage.updatePost(postId, {
      status: "published",
      facebookPostId: fbResult.post_id || fbResult.id,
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
    releaseLock();
  }
}

/**
 * Unified entry point for Button B: Generate & Publish
 */
async function generateAndPublishQuote(preferredTheme = null) {
  if (!acquireLock()) {
    throw new Error("Another publishing job is already in progress. Please wait a moment.");
  }

  try {
    // 1. Generate unique quote
    const { quote, theme, quoteRecord } = await quoteService.generateUniqueQuote(
      preferredTheme,
      "manual_ai"
    );

    // 2. Publish quote
    const post = await publishQuote({
      quoteText: quote,
      source: "manual_ai",
      quoteId: quoteRecord.id,
    });

    return post;
  } finally {
    releaseLock();
  }
}

/**
 * Unified entry point for Button A: Publish My Quote
 */
async function publishUserQuote(quoteText) {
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
    });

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
  acquireLock,
  releaseLock,
};
