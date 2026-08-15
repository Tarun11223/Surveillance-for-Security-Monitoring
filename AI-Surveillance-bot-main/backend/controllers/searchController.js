import Groq from "groq-sdk";
import { EventLog } from "../models/EventLog.js";
import { createTextEmbedding } from "../services/embeddingService.js";

const VECTOR_INDEX_NAME = process.env.VECTOR_INDEX_NAME || "scene_vector_index";
const SEARCH_TOP_K = Number(process.env.SEARCH_TOP_K || 3);
const SEARCH_NUM_CANDIDATES = Number(process.env.SEARCH_NUM_CANDIDATES || 120);
const SEARCH_GROQ_MODEL = process.env.SEARCH_GROQ_MODEL || process.env.GROQ_MODEL || "llama-3.1-8b-instant";
const BACKEND_PUBLIC_URL = process.env.BACKEND_PUBLIC_URL || `http://localhost:${process.env.PORT || 4000}`;

const groqClient = process.env.GROQ_API_KEY
  ? new Groq({ apiKey: process.env.GROQ_API_KEY })
  : null;

function normalizeImageUrl(imageRef) {
  if (!imageRef) {
    return null;
  }
  if (/^https?:\/\//i.test(imageRef)) {
    return imageRef;
  }
  return new URL(imageRef, BACKEND_PUBLIC_URL).toString();
}

function buildFallbackSummary(query, matches) {
  if (!matches.length) {
    return `No semantically similar scene logs were found for \"${query}\" in the indexed footage window.`;
  }

  const high = matches[0];
  const confidence = typeof high.score === "number" ? high.score.toFixed(4) : "n/a";
  return `Matched ${matches.length} scene descriptions for \"${query}\". Top match confidence: ${confidence}. Review the returned frames for operator verification.`;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(value) {
  return normalizeText(value)
    .split(" ")
    .filter((token) => token.length >= 2);
}

function computeLexicalScore(query, text) {
  const normalizedQuery = normalizeText(query);
  const normalizedText = normalizeText(text);
  const queryTokens = tokenize(query);
  const textTokens = new Set(tokenize(text));

  if (!normalizedQuery || !normalizedText) {
    return { score: 0, matchedTerms: [] };
  }

  let score = 0;
  const matchedTerms = [];

  if (normalizedText.includes(normalizedQuery)) {
    score += 1.4;
    matchedTerms.push(normalizedQuery);
  }

  for (const token of queryTokens) {
    if (textTokens.has(token)) {
      score += token.length >= 5 ? 0.65 : 0.45;
      matchedTerms.push(token);
    }
  }

  const uniqueTerms = Array.from(new Set(matchedTerms));
  return {
    score,
    matchedTerms: uniqueTerms
  };
}

function computeEventWeight(eventType) {
  if (eventType === "scene_description") {
    return 1;
  }
  if (eventType === "ocr") {
    return 0.78;
  }
  if (eventType === "human_detection") {
    return 0.45;
  }
  return 0.35;
}

function dedupeMatches(matches) {
  const seen = new Set();
  const deduped = [];

  for (const match of matches) {
    const fingerprint = [
      match.imageRef || "",
      normalizeText(match.sceneDescription).slice(0, 120),
      match.eventType || ""
    ].join("|");

    if (seen.has(fingerprint)) {
      continue;
    }
    seen.add(fingerprint);
    deduped.push(match);
  }

  return deduped;
}

async function summarizeWithGroq(query, matches) {
  if (!groqClient) {
    console.warn("[search] Groq API not configured; using fallback summary");
    return buildFallbackSummary(query, matches);
  }

  if (!matches.length) {
    return buildFallbackSummary(query, matches);
  }

  const compact = matches.map((item) => ({
    timestamp: item.timestamp,
    score: item.score,
    eventType: item.eventType,
    sceneDescription: item.sceneDescription,
    imageUrl: item.imageUrl
  }));

  try {
    const completion = await groqClient.chat.completions.create({
      model: SEARCH_GROQ_MODEL,
      temperature: 0.2,
      max_tokens: 300,
      messages: [
        {
          role: "system",
          content:
            "You are a surveillance analyst assistant. Summarize findings in 2-4 concise sentences for a security guard. Mention confidence level and whether escalation or further monitoring is needed."
        },
        {
          role: "user",
          content: `Operator Query: "${query}"\n\nMatched Events (${matches.length} results):\n${JSON.stringify(compact, null, 2)}\n\nProvide a brief tactical summary.`
        }
      ]
    });

    const summary = completion?.choices?.[0]?.message?.content?.trim();
    if (!summary) {
      console.warn("[search] Groq returned empty response");
      return buildFallbackSummary(query, matches);
    }
    return summary;
  } catch (error) {
    console.error("[search] Groq summarization failed", error.message);
    return buildFallbackSummary(query, matches);
  }
}

export async function handleSemanticSearch(req, res) {
  try {
    const query = String(req.body?.query || "").trim();

    if (!query) {
      return res.status(400).json({ error: "query is required" });
    }

    if (query.length < 3) {
      return res.status(400).json({ error: "query must be at least 3 characters" });
    }

    console.log(`[search] query: "${query}"`);

    const queryVector = await createTextEmbedding(query);
    if (!queryVector || !Array.isArray(queryVector) || queryVector.length === 0) {
      return res.status(400).json({ error: "Unable to generate embedding for query" });
    }

    console.log(`[search] query vector dimensions: ${queryVector.length}`);

    const pipeline = [
      {
        $vectorSearch: {
          index: VECTOR_INDEX_NAME,
          path: "vectorEmbedding",
          queryVector,
          numCandidates: SEARCH_NUM_CANDIDATES,
          limit: Math.max(SEARCH_TOP_K * 6, 12),
          filter: {
            $or: [
              { eventType: "scene_description" },
              { eventType: "ocr" },
              { eventType: "human_detection" }
            ],
            vectorEmbedding: { $exists: true }
          }
        }
      },
      {
        $match: {
          vectorEmbedding: { $exists: true, $type: "array", $ne: [] }
        }
      },
      {
        $sort: { score: -1 }
      },
      {
        $limit: SEARCH_TOP_K
      },
      {
        $project: {
          _id: 1,
          timestamp: 1,
          eventType: 1,
          message: 1,
          data: 1,
          imageRef: 1,
          score: { $meta: "vectorSearchScore" }
        }
      }
    ];

    const records = await EventLog.aggregate(pipeline);
    console.log(`[search] found ${records.length} matching documents`);

    const rawMatches = records.map((record) => {
      const sceneDescription =
        record?.data?.sceneDescription || record?.data?.caption || record?.message || "";
      const lexical = computeLexicalScore(query, `${sceneDescription} ${record?.message || ""}`);
      const vectorScore = Number(record.score || 0);
      const eventWeight = computeEventWeight(record.eventType);
      const blendedScore = vectorScore * 0.55 + lexical.score * 0.35 + eventWeight * 0.1;

      return {
        id: String(record._id),
        timestamp: record.timestamp,
        eventType: record.eventType,
        message: record.message,
        score: vectorScore,
        blendedScore,
        sceneDescription,
        imageRef: record.imageRef || null,
        imageUrl: normalizeImageUrl(record.imageRef),
        matchedTerms: lexical.matchedTerms
      };
    });

    const matches = dedupeMatches(
      rawMatches
        .sort((a, b) => b.blendedScore - a.blendedScore || b.score - a.score)
        .slice(0, SEARCH_TOP_K)
    );

    const summary = await summarizeWithGroq(query, matches);

    return res.json({
      query,
      summary,
      count: matches.length,
      matches,
      _debug: {
        queryVectorDimensions: queryVector.length,
        searchIndex: VECTOR_INDEX_NAME
      }
    });
  } catch (error) {
    console.error("[api] /api/search error", error.message, error);

    let hint = undefined;
    if (error?.message?.includes("$vectorSearch") || error?.message?.includes("index")) {
      hint =
        "MongoDB Atlas Vector Search index is missing or misconfigured. Create an index on EventLog.vectorEmbedding with matching dimensions.";
    } else if (error?.message?.includes("vectorEmbedding")) {
      hint = "Vector field mismatch. Ensure all indexed events have vectorEmbedding arrays.";
    }

    return res.status(500).json({
      error: "Semantic search failed " + error.message,
      hint
    });
  }
}
