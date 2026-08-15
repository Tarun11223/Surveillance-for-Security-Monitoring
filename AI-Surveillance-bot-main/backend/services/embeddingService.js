const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "text-embedding-3-small";
const LOCAL_FALLBACK_DIMENSIONS = Number(process.env.EMBEDDING_DIMENSIONS || 384);
const MAX_TEXT_LENGTH = Number(process.env.EMBEDDING_TEXT_MAX_LENGTH || 1024);
const OPENAI_EMBEDDING_URL = process.env.OPENAI_EMBEDDING_URL || "https://api.openai.com/v1/embeddings";
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || "";

const MODEL_DIMENSION_HINTS = {
  "text-embedding-3-small": 1536,
  "text-embedding-3-large": 3072,
  "text-embedding-ada-002": 1536
};

function normalizeText(input) {
  if (typeof input !== "string") {
    return "";
  }
  return input.trim().slice(0, MAX_TEXT_LENGTH);
}

function hashToken(token) {
  let hash = 2166136261;
  for (let i = 0; i < token.length; i += 1) {
    hash ^= token.charCodeAt(i);
    hash *= 16777619;
  }
  return Math.abs(hash >>> 0);
}

function normalizeVector(vector) {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!magnitude) {
    return vector;
  }
  return vector.map((value) => value / magnitude);
}

function createHashedEmbedding(text) {
  const vector = new Array(LOCAL_FALLBACK_DIMENSIONS).fill(0);
  const normalized = text.toLowerCase();
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const bigrams = [];

  for (let i = 0; i < tokens.length - 1; i += 1) {
    bigrams.push(`${tokens[i]}_${tokens[i + 1]}`);
  }

  const charWindows = [];
  const compact = normalized.replace(/\s+/g, " ").trim();
  for (let i = 0; i < compact.length - 2; i += 1) {
    const gram = compact.slice(i, i + 3).trim();
    if (gram.length === 3) {
      charWindows.push(gram);
    }
  }

  for (const token of [...tokens, ...bigrams, ...charWindows]) {
    const index = hashToken(token) % LOCAL_FALLBACK_DIMENSIONS;
    vector[index] += 1;
  }

  return normalizeVector(vector);
}

export async function createTextEmbedding(text) {
  const normalized = normalizeText(text);
  if (!normalized) {
    return null;
  }

  if (!OPENAI_API_KEY) {
    return createHashedEmbedding(normalized);
  }

  const response = await fetch(OPENAI_EMBEDDING_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${OPENAI_API_KEY}`
    },
    body: JSON.stringify({
      model: EMBEDDING_MODEL,
      input: normalized
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`Embedding API failed: ${response.status} ${errorText}`);
  }

  const payload = await response.json();
  const values = payload?.data?.[0]?.embedding;

  if (!Array.isArray(values) || !values.length) {
    throw new Error("Embedding model returned an empty vector");
  }

  return values.map((value) => Number(value));
}

export function getEmbeddingModelName() {
  return EMBEDDING_MODEL;
}

export function isOpenAIEmbeddingEnabled() {
  return Boolean(OPENAI_API_KEY);
}

export function getExpectedEmbeddingDimensions() {
  if (!isOpenAIEmbeddingEnabled()) {
    return LOCAL_FALLBACK_DIMENSIONS;
  }

  const hinted = MODEL_DIMENSION_HINTS[EMBEDDING_MODEL];
  return Number.isFinite(hinted) ? hinted : 1536;
}

export function extractSceneSearchText(payload) {
  const data = payload?.data || {};
  const text = data?.sceneDescription || data?.caption || payload?.message || "";
  return normalizeText(text);
}
