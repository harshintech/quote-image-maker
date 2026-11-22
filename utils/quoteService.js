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
 * Checks quote against entire historical database for:
 * 1. Exact match
 * 2. Lexical word overlap (Jaccard > 0.60)
 * 3. Semantic similarity (Cosine > 0.79)
 */
async function checkUniqueness(candidateText) {
  const normalizedCandidate = storage.normalizeQuote(candidateText);
  const allQuotes = storage.getAllQuotes();

  // 1. Exact duplicate check
  for (const q of allQuotes) {
    if (q.normalizedText === normalizedCandidate) {
      return {
        isUnique: false,
        similarityScore: 1.0,
        matchedQuoteId: q.id,
        matchedQuoteText: q.text,
        rejectionReason: `Exact duplicate of quote #${q.id}`,
        embedding: null,
      };
    }
  }

  // 2. Lexical token overlap check
  for (const q of allQuotes) {
    const jaccard = getJaccardSimilarity(candidateText, q.text);
    if (jaccard > 0.60) {
      return {
        isUnique: false,
        similarityScore: parseFloat(jaccard.toFixed(4)),
        matchedQuoteId: q.id,
        matchedQuoteText: q.text,
        rejectionReason: `High lexical overlap (${(jaccard * 100).toFixed(0)}%) with quote #${q.id}`,
        embedding: null,
      };
    }
  }

  // 3. Semantic embedding check
  const candidateEmbedding = await getEmbedding(candidateText);

  let maxSimilarity = 0;
  let closestQuote = null;

  if (candidateEmbedding) {
    for (const q of allQuotes) {
      if (q.embedding && Array.isArray(q.embedding)) {
        const sim = cosineSimilarity(candidateEmbedding, q.embedding);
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

  const lengthVariations = [
    "A single sharp, impactful sentence (10-18 words).",
    "Two concise, hard-hitting sentences (20-35 words).",
    "A short philosophical observation of 2 to 3 sentences (30-50 words).",
  ];
  const requestedLength = lengthVariations[attemptNumber % lengthVariations.length];

  const systemPrompt = `You are a master philosopher, strategist, and keen observer of human nature writing for the elite publication 'Everytime Winning'.
Your task is to write a single, completely original, thought-provoking philosophical quote.

THEME: ${theme}
TARGET LENGTH: ${requestedLength}

CRITICAL RULES:
1. NEVER write generic motivational cliches (ABSOLUTELY NO: "never give up", "believe in yourself", "chase your dreams", "stay positive", "keep grinding", "the light will shine").
2. NEVER attribute the quote to any person, philosopher, or figure (NO "- Marcus Aurelius", NO "- Sun Tzu", NO quotation marks around the whole quote).
3. Quotes should feel like heavy, timeless observations about human nature, power, silence, resilience, or destiny.
4. Avoid formulaic structures like "X is not Y, it is Z" or "The one who X will always Y".
5. Return ONLY the quote text itself. Do not include introductory text, explanations, or quotes.`;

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
  getEmbedding,
  cosineSimilarity,
  getJaccardSimilarity,
};
