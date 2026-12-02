const axios = require("axios");
const storage = require("./storage");

const THEMES = [
  "Dark psychology and manipulation",
  "Power, strategy and human nature",
  "Philosophy and wisdom",
  "Nature and its lessons",
  "Love, heartbreak and relationships",
  "Life, struggles and reality",
  "Sadness, loneliness and isolation",
  "The mentality of a lone warrior",
  "Warriors, swordsmen and battles",
  "Kings, empires and leadership",
  "Ancient wisdom",
  "Wise old monks and philosophers",
  "Political philosophy, power structures and leadership",
  "Stoicism",
  "Discipline, self-respect and ambition",
  "Betrayal, silence and resilience",
  "Anime-inspired warrior philosophy and pain",
  "Samurai bushido, focus and mastery",
  "Emotional detachment and mental toughness",
  "Ego, humility and silent strength",
  "Wealth, patience and calculated ambition",
  "Trust, loyalty and cold reality",
  "Heartbreak, healing and self-worth",
  "Karma, destiny and passing time",
];

// Stopwords for lexical token similarity
const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from", "has", "he",
  "in", "is", "it", "its", "of", "on", "that", "the", "to", "was", "were",
  "will", "with", "you", "your", "they", "their", "this", "those", "or", "but"
]);

/**
 * Calculates Cosine Similarity between two numerical vectors
 */
function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Tokenizes text removing punctuation and stopwords
 */
function tokenize(text) {
  return text
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

/**
 * Calculates Jaccard token overlap between two strings
 */
function getJaccardSimilarity(textA, textB) {
  const setA = new Set(tokenize(textA));
  const setB = new Set(tokenize(textB));
  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  for (const word of setA) {
    if (setB.has(word)) intersection++;
  }
  const union = new Set([...setA, ...setB]).size;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Fetches embedding vector from OpenAI text-embedding-3-small
 */
async function getEmbedding(text) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.warn("⚠️ OPENAI_API_KEY not set. Skipping embedding generation.");
    return null;
  }

  try {
    const response = await axios.post(
      "https://api.openai.com/v1/embeddings",
      {
        model: "text-embedding-3-small",
        input: text.trim(),
      },
      {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        timeout: 15000,
      }
    );
    return response.data.data[0].embedding;
  } catch (err) {
    console.error("OpenAI Embedding Error:", err.response ? err.response.data : err.message);
    return null;
  }
}

/**
 * Fast local-only uniqueness check (exact match + lexical Jaccard overlap).
 * Safe to run before external OpenAI calls to filter known duplicates instantly.
 */
function checkLocalUniqueness(candidateText, preloadedQuotes = null) {
  const normalizedCandidate = storage.normalizeQuote(candidateText);
  const allQuotes = preloadedQuotes || storage.getAllQuotes();

  // 1. Exact duplicate check against ALL historical quotes
  for (const q of allQuotes) {
    if (q.normalizedText === normalizedCandidate) {
      return {
        isUnique: false,
        similarityScore: 1.0,
        matchedQuoteId: q.id,
        matchedQuoteText: q.text,
        rejectionReason: `Exact duplicate of quote #${q.id}`,
      };
    }
  }

  // 2. Lexical token overlap check (excluding redundant rejected_duplicate rows for speed)
  for (const q of allQuotes) {
    if (q.status === "rejected_duplicate") continue;
    const jaccard = getJaccardSimilarity(candidateText, q.text);
    if (jaccard > 0.60) {
      return {
        isUnique: false,
        similarityScore: parseFloat(jaccard.toFixed(4)),
        matchedQuoteId: q.id,
        matchedQuoteText: q.text,
        rejectionReason: `High lexical overlap (${(jaccard * 100).toFixed(0)}%) with quote #${q.id}`,
      };
    }
  }

  return { isUnique: true, similarityScore: 0, matchedQuoteId: null, rejectionReason: null };
}

/**
 * Checks quote against entire historical database for:
 * 1. Exact match
 * 2. Lexical word overlap (Jaccard > 0.60)
 * 3. Semantic similarity (Cosine > 0.79)
 */
async function checkUniqueness(candidateText) {
  const allQuotes = storage.getAllQuotes();
  const localCheck = checkLocalUniqueness(candidateText, allQuotes);
  if (!localCheck.isUnique) {
    return { ...localCheck, embedding: null };
  }

  // 3. Semantic embedding check against separated embeddings cache
  const candidateEmbedding = await getEmbedding(candidateText);
  const embeddingsMap = storage.getAllEmbeddings();

  let maxSimilarity = 0;
  let closestQuote = null;

  if (candidateEmbedding) {
    for (const q of allQuotes) {
      if (q.status === "rejected_duplicate") continue;
      const storedVec = q.embedding || embeddingsMap[q.id];
      if (storedVec && Array.isArray(storedVec)) {
        const sim = cosineSimilarity(candidateEmbedding, storedVec);
        if (sim > maxSimilarity) {
          maxSimilarity = sim;
          closestQuote = q;
        }
      }
    }

    // Threshold: 0.79 captures paraphrased/semantic duplicates while allowing distinct thoughts
    if (maxSimilarity >= 0.79) {
      return {
        isUnique: false,
        similarityScore: parseFloat(maxSimilarity.toFixed(4)),
        matchedQuoteId: closestQuote ? closestQuote.id : null,
        matchedQuoteText: closestQuote ? closestQuote.text : null,
        rejectionReason: `Semantic paraphrase detected (${(maxSimilarity * 100).toFixed(1)}% similarity) of quote #${closestQuote ? closestQuote.id : ""}`,
        embedding: candidateEmbedding,
      };
    }
  }

  return {
    isUnique: true,
    similarityScore: parseFloat(maxSimilarity.toFixed(4)),
    matchedQuoteId: closestQuote ? closestQuote.id : null,
    rejectionReason: null,
    embedding: candidateEmbedding,
  };
}

/**
 * Chooses the next theme to maintain natural variety
 */
function pickNextTheme(preferredTheme) {
  if (preferredTheme && THEMES.includes(preferredTheme)) {
    return preferredTheme;
  }

  const quotes = storage.getAllQuotes();
  const recentThemes = quotes.slice(-10).map((q) => q.theme);

  // Pick themes that haven't appeared in the last few quotes
  const available = THEMES.filter((t) => !recentThemes.includes(t));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }

  // Fallback to random theme
  return THEMES[Math.floor(Math.random() * THEMES.length)];
}

/**
 * Generates an original quote using OpenAI gpt-4o-mini
 */
async function generateRawQuote(theme, attemptNumber = 1) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY is not configured.");
  }

  // Get recent 15 accepted quotes to explicitly forbid similar ideas/structures
  const recentQuotes = storage
    .getAcceptedQuotes()
    .slice(-15)
    .map((q, idx) => `${idx + 1}. "${q.text}"`)
    .join("\n");

  const shortMediumVariations = [
    "A single short, sharp sentence (8-16 words).",
    "Two very short, direct sentences (12-22 words total).",
    "A clear, punchy 2-line life truth (14-24 words).",
  ];
  const allowLongQuote = attemptNumber === 1 && Math.random() < 0.25;
  const requestedLength = allowLongQuote
    ? "A deeper, complete 2-3 sentence quote (26-42 words) told in very simple daily words."
    : shortMediumVariations[Math.floor(Math.random() * shortMediumVariations.length)];

  const systemPrompt = `You write powerful, viral quotes for the Facebook Reels page 'Everytime Winning' (audience: India & worldwide).

THEME: ${theme}
TARGET LENGTH: ${requestedLength}

LANGUAGE STYLE (EXTREMELY IMPORTANT):
- Use VERY SIMPLE, EASY, EVERYDAY ENGLISH that any student or regular person across India and the world understands quickly.
- Use common daily words (like: silence, respect, focus, time, pain, peace, work, people, trust, mind, alone, calm, strong, loyalty, truth, habits).
- STRICTLY AVOID difficult, rare, fancy, poetic, or bookish words (NO words like: "superfluous", "tranquility", "oblivion", "acquiescence", "vicissitude", "unyielding", "relentless abyss", "forged in the crucible", "reverence", "decrees").
- Keep sentences clear and direct so viewers can finish reading comfortably within a 5-second Reel.

OTHER CRITICAL RULES:
1. NEVER write generic boring cliches ("never give up", "believe in yourself", "chase your dreams", "stay positive", "keep grinding").
2. NEVER attribute the quote to any person or author (NO "- Marcus Aurelius", NO "- Sun Tzu", NO wrapping quotation marks).
3. Return ONLY the clean quote text itself — no intro, no hashtags, no quotes.`;

  const userPrompt = `Generate a fresh, unique quote exploring the theme of "${theme}".

${recentQuotes ? `CRITICAL: Do NOT repeat, paraphrase, or mimic any of these recently published quotes:\n${recentQuotes}\n` : ""}

Make this quote fresh, memorable, emotionally sharp, and distinctly original.`;

  const response = await axios.post(
    "https://api.openai.com/v1/chat/completions",
    {
      model: "gpt-4o-mini",
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.85 + (attemptNumber - 1) * 0.05,
      max_tokens: 150,
    },
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      timeout: 20000,
    }
  );

  let raw = response.data.choices[0].message.content.trim();
  // Strip wrapping quotes if AI added them
  raw = raw.replace(/^["'“](.*)["'”]$/, "$1").trim();
  return raw;
}

/**
 * Generates an original quote with strict duplicate verification and retry limit
 *
 * @param {string} [preferredTheme] - Optional theme
 * @param {string} [source] - 'automatic' | 'manual_ai'
 * @returns {Promise<{ quote: string, theme: string, quoteRecord: object }>}
 */
async function generateUniqueQuote(preferredTheme = null, source = "automatic") {
  const MAX_ATTEMPTS = 5;
  const theme = pickNextTheme(preferredTheme);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    console.log(`[QuoteGen] Attempt ${attempt}/${MAX_ATTEMPTS} for theme: "${theme}"`);

    const candidateText = await generateRawQuote(theme, attempt);
    const uniqueness = await checkUniqueness(candidateText);

    if (uniqueness.isUnique) {
      console.log(`[QuoteGen] ✅ Unique quote accepted on attempt ${attempt}: "${candidateText}"`);

      const quoteRecord = storage.addQuote({
        text: candidateText,
        theme,
        source,
        status: "accepted",
        similarityScore: uniqueness.similarityScore,
        embedding: uniqueness.embedding,
      });

      return {
        quote: candidateText,
        theme,
        quoteRecord,
      };
    } else {
      console.warn(
        `[QuoteGen] ❌ Duplicate detected on attempt ${attempt}: ${uniqueness.rejectionReason}`
      );

      // Save rejected quote to database for audit trail & long-term duplicate tracking
      storage.addQuote({
        text: candidateText,
        theme,
        source,
        status: "rejected_duplicate",
        similarityScore: uniqueness.similarityScore,
        rejectionReason: uniqueness.rejectionReason,
        matchedQuoteId: uniqueness.matchedQuoteId,
        embedding: uniqueness.embedding,
      });
    }
  }

  // If all attempts failed
  const errorMsg = `Unable to generate a sufficiently unique quote after ${MAX_ATTEMPTS} attempts. Refusing to publish duplicate content.`;
  console.error(`[QuoteGen] 🛑 ${errorMsg}`);
  throw new Error(errorMsg);
}

module.exports = {
  THEMES,
  generateUniqueQuote,
  checkUniqueness,
  checkLocalUniqueness,
  getEmbedding,
  cosineSimilarity,
  getJaccardSimilarity,
};
