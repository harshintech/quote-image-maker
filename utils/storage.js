const fs = require("fs");
const path = require("path");

const STORAGE_DIR = path.join(__dirname, "..", "storage");
const QUOTES_FILE = path.join(STORAGE_DIR, "quotes.json");
const EMBEDDINGS_FILE = path.join(STORAGE_DIR, "embeddings.json");
const POSTS_FILE = path.join(STORAGE_DIR, "posts.json");
const SCHEDULER_FILE = path.join(STORAGE_DIR, "scheduler.json");

// In-memory cache for fast semantic embedding lookup
let embeddingsCache = null;

// Ensure storage directory exists
if (!fs.existsSync(STORAGE_DIR)) {
  fs.mkdirSync(STORAGE_DIR, { recursive: true });
}

// Helper: atomic JSON write to prevent corrupt files on restart
function atomicWriteJson(filePath, data, compact = false) {
  const tempPath = `${filePath}.${Date.now()}.${Math.random().toString(36).substring(2)}.tmp`;
  const serialized = compact ? JSON.stringify(data) : JSON.stringify(data, null, 2);
  fs.writeFileSync(tempPath, serialized, "utf8");
  try {
    fs.renameSync(tempPath, filePath);
  } catch (err) {
    // Fallback for Windows if rename fails due to lock
    fs.writeFileSync(filePath, serialized, "utf8");
    if (fs.existsSync(tempPath)) {
      try { fs.unlinkSync(tempPath); } catch (_) {}
    }
  }
}

function readJsonFile(filePath, defaultValue, compact = false) {
  try {
    if (!fs.existsSync(filePath)) {
      atomicWriteJson(filePath, defaultValue, compact);
      return defaultValue;
    }
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    console.error(`Error reading ${filePath}:`, err.message);
    return defaultValue;
  }
}

// ==========================
// Embeddings Store (Separated from quotes.json to prevent file bloat)
// ==========================
function getAllEmbeddings() {
  if (!embeddingsCache) {
    embeddingsCache = readJsonFile(EMBEDDINGS_FILE, {}, true);
  }
  return embeddingsCache;
}

function saveEmbedding(quoteId, vector) {
  if (!quoteId || !Array.isArray(vector) || vector.length === 0) return;
  const cache = getAllEmbeddings();
  cache[quoteId] = vector;
  embeddingsCache = cache;
  atomicWriteJson(EMBEDDINGS_FILE, cache, true);
}

function getEmbeddingForQuote(quoteId) {
  const cache = getAllEmbeddings();
  return cache[quoteId] || null;
}

// One-time safe migration: move inline embeddings from quotes.json -> compact embeddings.json
(function migrateInlineEmbeddings() {
  try {
    if (!fs.existsSync(QUOTES_FILE)) return;
    const raw = fs.readFileSync(QUOTES_FILE, "utf8");
    const quotes = JSON.parse(raw);
    if (!Array.isArray(quotes)) return;

    let migratedCount = 0;
    const cache = getAllEmbeddings();

    for (const q of quotes) {
      if (q && Array.isArray(q.embedding) && q.embedding.length > 0) {
        cache[q.id] = q.embedding;
        delete q.embedding;
        q.hasEmbedding = true;
        migratedCount++;
      }
    }

    if (migratedCount > 0) {
      embeddingsCache = cache;
      atomicWriteJson(EMBEDDINGS_FILE, cache, true);
      atomicWriteJson(QUOTES_FILE, quotes, false);
      console.log(`[Storage] Migrated ${migratedCount} quote embeddings into compact embeddings.json`);
    }
  } catch (err) {
    console.warn("[Storage] Embedding migration check skipped:", err.message);
  }
})();

// ==========================
// Quotes Store
// ==========================
function getAllQuotes() {
  return readJsonFile(QUOTES_FILE, []);
}

function getAcceptedQuotes() {
  const all = getAllQuotes();
  return all.filter((q) => q.status === "accepted" || q.status === "published");
}

function addQuote(quoteData) {
  const quotes = getAllQuotes();
  const id = quoteData.id || `quote_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
  const hasEmbedding = Array.isArray(quoteData.embedding) && quoteData.embedding.length > 0;

  if (hasEmbedding) {
    saveEmbedding(id, quoteData.embedding);
  }

  const newQuote = {
    id,
    text: quoteData.text.trim(),
    normalizedText: normalizeQuote(quoteData.text),
    author: quoteData.author ? quoteData.author.trim() : null,
    citation: quoteData.citation || null,
    theme: quoteData.theme || "Philosophy and wisdom",
    source: quoteData.source || "research", // 'research' | 'manual_ai' | 'user_written' | 'automatic'
    sourceSite: quoteData.sourceSite || null,
    sourceUrl: quoteData.sourceUrl || null,
    verificationStatus: quoteData.verificationStatus || null,
    discoveredAt: quoteData.discoveredAt || null,
    status: quoteData.status || "accepted", // 'accepted' | 'rejected_duplicate' | 'published'
    similarityScore: quoteData.similarityScore !== undefined ? quoteData.similarityScore : null,
    rejectionReason: quoteData.rejectionReason || null,
    matchedQuoteId: quoteData.matchedQuoteId || null,
    hasEmbedding,
    createdAt: quoteData.createdAt || new Date().toISOString(),
  };

  quotes.push(newQuote);
  atomicWriteJson(QUOTES_FILE, quotes);
  return newQuote;
}

function updateQuote(id, updates) {
  const quotes = getAllQuotes();
  const idx = quotes.findIndex((q) => q.id === id);
  if (idx !== -1) {
    quotes[idx] = { ...quotes[idx], ...updates, updatedAt: new Date().toISOString() };
    atomicWriteJson(QUOTES_FILE, quotes);
    return quotes[idx];
  }
  return null;
}

// Normalize quote for text comparison
function normalizeQuote(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// ==========================
// Posts Store (Publishing History)
// ==========================
function getAllPosts() {
  return readJsonFile(POSTS_FILE, []);
}

function getPostById(id) {
  const posts = getAllPosts();
  return posts.find((p) => p.id === id) || null;
}

function addPost(postData) {
  const posts = getAllPosts();
  const newPost = {
    id: postData.id || `post_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    quoteId: postData.quoteId || null,
    quoteText: postData.quoteText,
    author: postData.author ? postData.author.trim() : null,
    citation: postData.citation || null,
    theme: postData.theme || null,
    sourceSite: postData.sourceSite || null,
    sourceUrl: postData.sourceUrl || null,
    verificationStatus: postData.verificationStatus || null,
    discoveredAt: postData.discoveredAt || null,
    imageUrl: postData.imageUrl || null,
    videoUrl: postData.videoUrl || null,
    cloudinaryPublicId: postData.cloudinaryPublicId || null,
    cloudinaryVideoPublicId: postData.cloudinaryVideoPublicId || null,
    mediaType: postData.mediaType || "reel",
    aspectRatio: postData.aspectRatio || "9:16",
    durationSeconds: postData.durationSeconds || 3,
    source: postData.source || "research", // 'research' | 'manual_ai' | 'user_written' | 'automatic'
    status: postData.status || "processing", // 'scheduled' | 'processing' | 'published' | 'failed' | 'cancelled'
    scheduledSlot: postData.scheduledSlot || null,
    scheduledTime: postData.scheduledTime || null,
    publishedAt: postData.publishedAt || null,
    facebookPostId: postData.facebookPostId || null,
    errorMessage: postData.errorMessage || null,
    retryCount: postData.retryCount || 0,
    createdAt: postData.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  posts.unshift(newPost); // Newest first
  atomicWriteJson(POSTS_FILE, posts);
  return newPost;
}

function updatePost(id, updates) {
  const posts = getAllPosts();
  const idx = posts.findIndex((p) => p.id === id);
  if (idx !== -1) {
    posts[idx] = {
      ...posts[idx],
      ...updates,
      updatedAt: new Date().toISOString(),
    };
    atomicWriteJson(POSTS_FILE, posts);
    return posts[idx];
  }
  return null;
}

// Clean up any stale "processing" posts after a server crash/reboot
function recoverStaleProcessingPosts() {
  const posts = getAllPosts();
  let changed = false;
  posts.forEach((p) => {
    if (p.status === "processing") {
      p.status = "failed";
      p.errorMessage = "Interrupted by server reboot or sudden termination.";
      p.updatedAt = new Date().toISOString();
      changed = true;
    }
  });
  if (changed) {
    atomicWriteJson(POSTS_FILE, posts);
  }
}

// ==========================
// Scheduler Store
// ==========================
const DEFAULT_SCHEDULER_STATE = {
  isActive: true,
  timezone: "Asia/Kolkata",
  scheduleTimes: [
    "01:00", "03:00", "05:00",
    "09:00", "10:00", "11:00", "12:00",
    "13:00", "15:00", "17:00", "18:00", "20:00", "22:00",
  ],
  slots: {}, // e.g. "2026-11-22_09:00": { id, date, time, status, postId, error, updatedAt }
  lastSuccessPostId: null,
  lastFailPostId: null,
  lastCheckTime: null,
};

function getSchedulerState() {
  const state = readJsonFile(SCHEDULER_FILE, DEFAULT_SCHEDULER_STATE);
  // Merge defaults and keep scheduleTimes synced with current 13-slot configuration
  return {
    ...DEFAULT_SCHEDULER_STATE,
    ...state,
    scheduleTimes: DEFAULT_SCHEDULER_STATE.scheduleTimes,
  };
}

function updateSchedulerState(updates) {
  const current = getSchedulerState();
  const updated = { ...current, ...updates };
  atomicWriteJson(SCHEDULER_FILE, updated);
  return updated;
}

function getSlot(slotId) {
  const state = getSchedulerState();
  return state.slots[slotId] || null;
}

function setSlot(slotId, slotData) {
  const state = getSchedulerState();
  state.slots[slotId] = {
    ...state.slots[slotId],
    ...slotData,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(SCHEDULER_FILE, state);
  return state.slots[slotId];
}

module.exports = {
  // Quotes
  getAllQuotes,
  getAcceptedQuotes,
  addQuote,
  updateQuote,
  normalizeQuote,
  getAllEmbeddings,
  getEmbeddingForQuote,
  saveEmbedding,

  // Posts
  getAllPosts,
  getPostById,
  addPost,
  updatePost,
  recoverStaleProcessingPosts,

  // Scheduler
  getSchedulerState,
  updateSchedulerState,
  getSlot,
  setSlot,
};
