const express = require("express");
const fs = require("fs");
const path = require("path");
require("dotenv").config();

const storage = require("./utils/storage");
const publisher = require("./utils/publisher");
const scheduler = require("./utils/scheduler");
const quoteService = require("./utils/quoteService");
const { generateQuoteImage } = require("./utils/imageGenerator");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());

// Prevent transient background network/API rejections from crashing the Render process
process.on("unhandledRejection", (reason) => {
  console.error("[Process] Unhandled Rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[Process] Uncaught Exception:", err);
});

// In-memory async job registry (eliminates Render 30s HTTP proxy timeouts)
const publishJobs = new Map();

function startBackgroundJob(type, runnerFn) {
  const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const job = {
    id: jobId,
    type,
    status: "processing",
    stage: "Queued...",
    post: null,
    error: null,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  publishJobs.set(jobId, job);

  // Clean up jobs older than 30 minutes
  const cutoff = Date.now() - 30 * 60 * 1000;
  for (const [k, v] of publishJobs.entries()) {
    if (v.createdAt < cutoff) publishJobs.delete(k);
  }

  const onProgress = (stageMsg) => {
    job.stage = stageMsg;
    job.updatedAt = Date.now();
  };

  setImmediate(async () => {
    try {
      const post = await runnerFn(onProgress);
      job.status = "completed";
      job.stage = "Published Reel to Facebook!";
      job.post = post;
      job.updatedAt = Date.now();
    } catch (err) {
      job.status = "failed";
      job.error = err.message || "Publishing job failed.";
      job.updatedAt = Date.now();
    }
  });

  return job;
}

/**
 * Optional Dashboard PIN protection for cloud deployments.
 * Active ONLY when process.env.DASHBOARD_PIN is configured in .env;
 * completely transparent locally when unset.
 */
function requireDashboardPin(req, res, next) {
  const configuredPin = (process.env.DASHBOARD_PIN || "").trim();
  if (!configuredPin) {
    return next();
  }
  const providedPin = (req.headers["x-dashboard-pin"] || "").trim();
  if (providedPin && providedPin === configuredPin) {
    return next();
  }
  return res.status(401).json({
    success: false,
    authRequired: true,
    error: "Dashboard PIN required or invalid.",
  });
}

// Serve frontend static assets with appropriate PWA & Service Worker headers
app.use(
  express.static(path.join(__dirname, "frontend"), {
    etag: false,
    maxAge: 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith("sw.js")) {
        res.set("Service-Worker-Allowed", "/");
        res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      } else if (filePath.endsWith("manifest.json")) {
        res.set("Content-Type", "application/manifest+json");
        res.set("Cache-Control", "no-cache");
      } else {
        res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      }
    },
  })
);

// Serve frontend
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "frontend", "index.html"));
});

// ==========================
// 1. Scheduler API
// ==========================

// Get complete scheduler status & today's schedule
app.get("/api/scheduler", (req, res) => {
  try {
    const status = scheduler.getDashboardStatus();
    res.json({ success: true, data: status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Toggle scheduler active/paused state
app.post("/api/scheduler/toggle", requireDashboardPin, (req, res) => {
  try {
    const { active } = req.body;
    const newState = scheduler.toggleActive(active);
    res.json({ success: true, isActive: newState });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================
// 2. Manual Publishing API
// ==========================

// Preview 9:16 quote frame (does not publish or write to DB/Cloudinary)
app.post("/api/preview-frame", requireDashboardPin, async (req, res) => {
  let tempPreviewPath = null;
  try {
    const { quote, author } = req.body;
    if (!quote || !quote.trim()) {
      return res.status(400).json({ success: false, error: "Please enter a quote to preview." });
    }
    const previewFile = path.join(__dirname, "reels", `preview_${Date.now()}.png`);
    const gen = await generateQuoteImage(quote.trim(), previewFile, author || null);
    tempPreviewPath = gen.filePath;
    const dataUrl = `data:image/png;base64,${gen.buffer.toString("base64")}`;
    res.json({ success: true, dataUrl, width: gen.width, height: gen.height });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (tempPreviewPath && fs.existsSync(tempPreviewPath)) {
      try { fs.unlinkSync(tempPreviewPath); } catch (_) {}
    }
  }
});

// Render Health Check Endpoint
app.get("/api/health", (req, res) => {
  res.json({
    ok: true,
    uptimeSeconds: Math.round(process.uptime()),
    busy: publisher.isLockBusy(),
  });
});

// Job Status Polling Endpoint (Render timeout-proof)
app.get("/api/jobs/:jobId", (req, res) => {
  const job = publishJobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({
      success: false,
      error: "Job not found or server restarted. Check Post History for status.",
    });
  }
  res.json({ success: true, job });
});

// Button A: Publish My Own Quote (Async 202 for Render compatibility)
app.post("/api/publish/user-quote", requireDashboardPin, (req, res) => {
  try {
    const { quote } = req.body;
    if (!quote || !quote.trim()) {
      return res.status(400).json({ success: false, error: "Please enter a quote before publishing." });
    }
    if (publisher.isLockBusy()) {
      return res.status(409).json({ success: false, error: "Another publishing job is already in progress. Please wait a moment." });
    }

    const job = startBackgroundJob("user_written", (onProgress) =>
      publisher.publishUserQuote(quote, onProgress)
    );
    res.status(202).json({ success: true, async: true, jobId: job.id, status: job.status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Button B: Generate & Publish Quote (AI Generated — Async 202 for Render compatibility)
app.post("/api/publish/generate-quote", requireDashboardPin, (req, res) => {
  try {
    const { theme } = req.body;
    if (publisher.isLockBusy()) {
      return res.status(409).json({ success: false, error: "Another publishing job is already in progress. Please wait a moment." });
    }

    const job = startBackgroundJob("manual_ai", (onProgress) =>
      publisher.generateAndPublishQuote(theme || null, onProgress)
    );
    res.status(202).json({ success: true, async: true, jobId: job.id, status: job.status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Manual Action 3: Find From Internet & Publish Now (Async 202 for Render compatibility)
app.post("/api/publish/find-internet-quote", requireDashboardPin, (req, res) => {
  try {
    const { theme } = req.body;
    if (publisher.isLockBusy()) {
      return res.status(409).json({ success: false, error: "Another publishing job is currently in progress. Please wait a moment." });
    }

    const job = startBackgroundJob("research", (onProgress) =>
      publisher.findFromInternetAndPublish(theme || null, onProgress)
    );
    res.status(202).json({ success: true, async: true, jobId: job.id, status: job.status });
  } catch (err) {
    console.error("Error in /api/publish/find-internet-quote:", err.message);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================
// 3. Post History API
// ==========================

// Preview 9:16 quote frame for a saved post without keeping PNGs on Cloudinary
app.get("/api/posts/:id/preview", async (req, res) => {
  let tempPreviewPath = null;
  try {
    const post = storage.getPostById(req.params.id);
    if (!post || !post.quoteText) {
      return res.status(404).json({ success: false, error: "Post not found." });
    }
    const previewFile = path.join(__dirname, "reels", `post_preview_${post.id}_${Date.now()}.png`);
    const gen = await generateQuoteImage(post.quoteText, previewFile, post.author || null);
    tempPreviewPath = gen.filePath;
    res.set("Content-Type", "image/png");
    res.set("Cache-Control", "public, max-age=86400");
    res.send(gen.buffer);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  } finally {
    if (tempPreviewPath && fs.existsSync(tempPreviewPath)) {
      try { fs.unlinkSync(tempPreviewPath); } catch (_) {}
    }
  }
});

// List posts with filtering & stats
app.get("/api/posts", (req, res) => {
  try {
    const { status, date, limit = 50, page = 1 } = req.query;
    let posts = storage.getAllPosts();

    // Filter by status
    if (status && status !== "all") {
      posts = posts.filter((p) => p.status === status);
    }

    // Filter by date (YYYY-MM-DD)
    if (date) {
      posts = posts.filter((p) => {
        const pDate = (p.publishedAt || p.createdAt || "").substring(0, 10);
        return pDate === date;
      });
    }

    // Stats summary across all posts
    const all = storage.getAllPosts();
    const stats = {
      total: all.length,
      published: all.filter((p) => p.status === "published").length,
      failed: all.filter((p) => p.status === "failed").length,
      processing: all.filter((p) => p.status === "processing").length,
      scheduled: all.filter((p) => p.status === "scheduled").length,
    };

    // Pagination
    const pageNum = parseInt(page, 10) || 1;
    const limitNum = parseInt(limit, 10) || 50;
    const startIndex = (pageNum - 1) * limitNum;
    const paginatedPosts = posts.slice(startIndex, startIndex + limitNum);

    res.json({
      success: true,
      posts: paginatedPosts,
      total: posts.length,
      stats,
      page: pageNum,
      totalPages: Math.ceil(posts.length / limitNum),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Retry a failed post (Async 202 for Render compatibility)
app.post("/api/posts/:id/retry", requireDashboardPin, (req, res) => {
  try {
    const { id } = req.params;
    const existing = storage.getPostById(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: `Post #${id} not found.` });
    }
    if (existing.status === "published") {
      return res.status(400).json({ success: false, error: `Post #${id} is already published.` });
    }
    if (publisher.isLockBusy()) {
      return res.status(409).json({ success: false, error: "Another publishing job is currently active. Please wait a moment." });
    }

    const job = startBackgroundJob("retry", (onProgress) => publisher.retryPost(id, onProgress));
    res.status(202).json({ success: true, async: true, jobId: job.id, status: job.status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==========================
// 4. Quotes & Themes API
// ==========================

// Get available themes
app.get("/api/themes", (req, res) => {
  res.json({ success: true, themes: quoteService.THEMES });
});

// Get quotes audit trail
app.get("/api/quotes", (req, res) => {
  try {
    const { status, limit = 50 } = req.query;
    let quotes = storage.getAllQuotes();

    if (status && status !== "all") {
      quotes = quotes.filter((q) => q.status === status);
    }

    // Exclude full float embedding vector to keep payload lightweight
    const sanitized = quotes.slice(-parseInt(limit, 10)).map((q) => ({
      id: q.id,
      text: q.text,
      author: q.author || null,
      citation: q.citation || null,
      theme: q.theme,
      source: q.source,
      sourceSite: q.sourceSite || null,
      sourceUrl: q.sourceUrl || null,
      verificationStatus: q.verificationStatus || null,
      discoveredAt: q.discoveredAt || null,
      status: q.status,
      similarityScore: q.similarityScore,
      rejectionReason: q.rejectionReason,
      matchedQuoteId: q.matchedQuoteId,
      createdAt: q.createdAt,
    })).reverse();

    res.json({ success: true, quotes: sanitized, total: quotes.length });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Test quote duplicate check endpoint
app.post("/api/quotes/check-duplicate", async (req, res) => {
  try {
    const { quote } = req.body;
    if (!quote) return res.status(400).json({ success: false, error: "Quote text required" });
    const result = await quoteService.checkUniqueness(quote);
    res.json({ success: true, result });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Facebook Page Connection Test
app.get("/api/status/facebook", async (req, res) => {
  try {
    const axios = require("axios");
    const pageId = process.env.FACEBOOK_PAGE_ID;
    const token = process.env.FACEBOOK_PAGE_ACCESS_TOKEN;

    if (!pageId || !token) {
      return res.status(400).json({ success: false, error: "Missing Facebook credentials" });
    }

    const fbRes = await axios.get(
      `https://graph.facebook.com/v23.0/${pageId}?fields=id,name,fan_count,verification_status&access_token=${token}`
    );

    res.json({
      success: true,
      connected: true,
      page: fbRes.data,
    });
  } catch (err) {
    res.status(500).json({
      success: false,
      connected: false,
      error: err.response && err.response.data ? err.response.data.error.message : err.message,
    });
  }
});

// ==========================
// 5. Backward Compatible Routes
// ==========================

// Legacy /generate route
app.post("/generate", async (req, res) => {
  try {
    const { quote } = req.body;
    if (!quote || !quote.trim()) {
      return res.status(400).send("Quote required");
    }

    const post = await publisher.publishUserQuote(quote);
    return res.json({
      success: true,
      imageUrl: post.imageUrl,
      facebookPostId: post.facebookPostId,
    });
  } catch (err) {
    return res.status(500).json({
      message: err.message,
      success: false,
    });
  }
});

// Legacy /add-quote route
app.post("/add-quote", (req, res) => {
  const { quote } = req.body;
  if (!quote || !quote.trim()) {
    return res.status(400).json({ message: "Quote is empty" });
  }

  storage.addQuote({
    text: quote.trim(),
    theme: "User Written",
    source: "user_written",
    status: "accepted",
  });

  res.json({ message: "Quote added successfully ✅" });
});

// Start background daily scheduler
scheduler.startScheduler();

// Start express server
app.listen(PORT, () => {
  console.log(`🚀 Everytime Winning Automation Server running at http://localhost:${PORT}`);
  console.log(`📅 Scheduler initialized with ${scheduler.SCHEDULE_TIMES.length} daily slots (IST - Asia/Kolkata)`);
});
