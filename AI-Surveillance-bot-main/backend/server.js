import http from "node:http";
import fs from "node:fs";
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import mongoose from "mongoose";
import { Server } from "socket.io";
import { EventLog } from "./models/EventLog.js";
import { Camera } from "./models/Camera.js";
import { handleSemanticSearch } from "./controllers/searchController.js";
import {
  createTextEmbedding,
  extractSceneSearchText,
  getEmbeddingModelName,
  getExpectedEmbeddingDimensions,
  isOpenAIEmbeddingEnabled
} from "./services/embeddingService.js";

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../.env') });

const app = express();
const server = http.createServer(app);

const PORT = Number(process.env.PORT || 4000);
const CORS_ORIGIN = process.env.CORS_ORIGIN || "http://localhost:5173";
const MAX_LOG_LIMIT = Number(process.env.MAX_LOG_LIMIT || 500);
const MONGO_URI = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/survillencebot";
const GROQ_API_KEY = process.env.GROQ_API_KEY || "";
const GROQ_MODEL = process.env.GROQ_MODEL || "llama-3.1-8b-instant";
const NARRATIVE_INTERVAL_SECONDS = Number(process.env.NARRATIVE_INTERVAL_SECONDS || 45);
const VECTOR_INDEX_NAME = process.env.VECTOR_INDEX_NAME || "scene_vector_index";
const VECTOR_INDEX_STRICT_STARTUP = String(process.env.VECTOR_INDEX_STRICT_STARTUP || "false").toLowerCase() === "true";
const VECTOR_INDEX_AUTO_CREATE = String(process.env.VECTOR_INDEX_AUTO_CREATE || "true").toLowerCase() === "true";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDistPath = path.resolve(__dirname, "..", "frontend", "dist");
const evidenceDirPath = path.resolve(__dirname, "..", "evidence");

function normalizeCameraSource(source, index = 0) {
  if (!source || typeof source !== "object") {
    return null;
  }

  const type = String(source.type || "pi_tcp").trim();

  if (type === "local_webcam") {
    const deviceIndex = Number(source.deviceIndex ?? source.index ?? 0);
    if (!Number.isInteger(deviceIndex) || deviceIndex < 0) {
      return null;
    }

    const id = String(source.id || `local-webcam-${deviceIndex}`).trim();
    const label =
      String(source.label || source.name || "").trim() ||
      `System Webcam (${deviceIndex})`;

    const lat = source.lat !== undefined ? Number(source.lat) : 37.7749;
    const lng = source.lng !== undefined ? Number(source.lng) : -122.4194;
    return {
      id,
      label,
      type: "local_webcam",
      deviceIndex,
      lat,
      lng
    };
  }

  const host = String(source.host || source.piHost || "").trim();
  const port = Number(source.port || source.piPort || 0);
  if (!host || !port) {
    return null;
  }

  const id = String(source.id || `camera-${index + 1}`).trim();
  const label =
    String(source.label || source.name || "").trim() ||
    `Raspberry Pi Camera ${index + 1} (${host}:${port})`;

  const lat = source.lat !== undefined ? Number(source.lat) : 37.7833;
  const lng = source.lng !== undefined ? Number(source.lng) : -122.4167;
  return {
    id,
    label,
    type,
    host,
    port,
    lat,
    lng
  };
}

function getCameraSourcesFromEnv() {
  const fallbackHost = String(process.env.PI_HOST || process.env.PI_ADDRESS || "10.12.97.35").trim();
  const fallbackPort = Number(process.env.PI_PORT || 8485);
  const includeLocalWebcam = String(process.env.ENABLE_LOCAL_WEBCAM_SOURCE || "true").toLowerCase() !== "false";

  const localWebcamSource = {
    id: "local-webcam-0",
    label: "System Webcam (Device 0)",
    type: "local_webcam",
    deviceIndex: 0,
    lat: 37.7749,
    lng: -122.4194
  };

  const fallback = includeLocalWebcam 
    ? [localWebcamSource] 
    : [
        {
          id: "pi-default",
          label: `Raspberry Pi Camera (${fallbackHost}:${fallbackPort})`,
          type: "pi_tcp",
          host: fallbackHost,
          port: fallbackPort,
          lat: 37.7833,
          lng: -122.4167
        }
      ];

  const raw = process.env.CAMERA_SOURCES_JSON;
  if (!raw) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return fallback;
    }

    const normalized = parsed
      .map((entry, index) => normalizeCameraSource(entry, index))
      .filter(Boolean);

    if (normalized.length === 0) {
      return fallback;
    }

    if (includeLocalWebcam && !normalized.some((entry) => entry.type === "local_webcam")) {
      normalized.push(localWebcamSource);
    }

    return normalized;
  } catch {
    return fallback;
  }
}

async function syncCamerasWithDb() {
  try {
    const dbCameras = await Camera.find().lean();
    
    // If DB is empty, migrate from ENV
    if (dbCameras.length === 0) {
      console.info("[boot] Camera collection empty. Migrating from environment variables...");
      const envSources = getCameraSourcesFromEnv();
      
      const toSave = envSources.map(s => ({
        id: s.id,
        label: s.label,
        type: s.type,
        host: s.host || null,
        port: s.port || null,
        deviceIndex: s.deviceIndex || null,
        lat: s.lat,
        lng: s.lng
      }));
      
      await Camera.insertMany(toSave);
      console.info(`[boot] Migrated ${toSave.length} cameras to MongoDB.`);
      return toSave;
    }
    
    console.info(`[boot] Loaded ${dbCameras.length} cameras from MongoDB.`);
    return dbCameras;
  } catch (err) {
    console.error("[boot] Failed to sync cameras with DB:", err.message);
    return getCameraSourcesFromEnv();
  }
}

// Initial placeholder until sync completes in start()
let cameraSources = getCameraSourcesFromEnv();
const defaultCameraSource = cameraSources[0];

fs.mkdirSync(evidenceDirPath, { recursive: true });

const io = new Server(server, {
  cors: {
    origin: CORS_ORIGIN,
    methods: ["GET", "POST"]
  },
  maxHttpBufferSize: 1e7,
  pingTimeout: 30000,
  pingInterval: 15000
});

const runtimeState = {
  workerOnline: false,
  frontendCount: 0,
  latestFrame: null,
  streamStatus: {
    cameraConnected: false,
    lastFrameAt: null,
    source: "worker"
  },
  latestMetrics: {
    people: 0,
    faces: [],
    ocrText: "",
    scene: "",
    health: "booting",
    cameraConnected: false
  },
  frames: {},
  metrics: {},
  streamStatuses: {},
  modes: {
    aiActive: true,
    humanCount: true,
    faceRec: false,
    ocr: false,
    describeScene: false
  },
  cameraSources,
  selectedCameraId: defaultCameraSource.id,
  cameraSource: defaultCameraSource,
  narrative: {
    summary:
      "Narrative paused: waiting for live camera telemetry before analysis.",
    riskTrend: "paused",
    keySignals: [],
    source: "bootstrap",
    lastUpdated: null
  },
  updatedAt: new Date().toISOString()
};

const memoryLogs = [];

function isMongoReady() {
  return mongoose.connection.readyState === 1;
}

function createMemoryLogDocument(payload) {
  const timestamp = payload?.timestamp ? new Date(payload.timestamp) : new Date();
  const doc = {
    _id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp,
    eventType: payload?.eventType || "system",
    severity: payload?.severity || "info",
    source: payload?.source || "worker",
    message: payload?.message || "Event received",
    data: payload?.data || {},
    imageRef: payload?.imageRef || null,
    searchableText: payload?.searchableText || null,
    vectorEmbedding: payload?.vectorEmbedding,
    embeddingModel: payload?.embeddingModel || null
  };

  memoryLogs.unshift(doc);
  if (memoryLogs.length > MAX_LOG_LIMIT) {
    memoryLogs.length = MAX_LOG_LIMIT;
  }

  return doc;
}

function getMemoryLogs(filter = {}, limit = 100) {
  const sanitizedLimit = Math.min(Math.max(Number(limit) || 1, 1), MAX_LOG_LIMIT);

  let logs = memoryLogs.slice();
  if (filter?.eventType) {
    logs = logs.filter((entry) => entry.eventType === filter.eventType);
  }

  if (filter?.$or && Array.isArray(filter.$or)) {
    logs = logs.filter((entry) => {
      return filter.$or.some((clause) => {
        if (clause?.eventType && entry.eventType === clause.eventType) {
          return true;
        }

        if (clause?.severity?.$in && Array.isArray(clause.severity.$in)) {
          return clause.severity.$in.includes(entry.severity);
        }

        return false;
      });
    });
  }

  return logs.slice(0, sanitizedLimit);
}

async function findLogs(filter = {}, limit = 100) {
  if (!isMongoReady()) {
    return getMemoryLogs(filter, limit);
  }

  return EventLog.find(filter)
    .sort({ timestamp: -1 })
    .limit(Math.min(Math.max(Number(limit) || 1, 1), MAX_LOG_LIMIT))
    .lean();
}

async function countLogs(filter = {}) {
  if (!isMongoReady()) {
    if (!filter || Object.keys(filter).length === 0) {
      return memoryLogs.length;
    }
    return getMemoryLogs(filter, MAX_LOG_LIMIT).length;
  }

  return EventLog.countDocuments(filter);
}

let narrativeTimer = null;
let activePort = PORT;

function nowIso() {
  return new Date().toISOString();
}

function getControlPayload() {
  return {
    modes: runtimeState.modes,
    cameraSource: runtimeState.cameraSource,
    cameraSources: runtimeState.cameraSources
  };
}

function sanitizeMongoUri(uri) {
  try {
    const parsed = new URL(uri);
    if (parsed.password) {
      parsed.password = "***";
    }
    return parsed.toString();
  } catch {
    return "[invalid-mongo-uri]";
  }
}

function listenWithPortFallback(preferredPort, maxAttempts = 5) {
  return new Promise((resolve, reject) => {
    const attempts = { count: 0 };

    const tryListen = (port) => {
      attempts.count += 1;
      activePort = port;

      server.once("error", (error) => {
        if (error?.code === "EADDRINUSE" && attempts.count < maxAttempts) {
          console.warn(`[boot] port ${port} in use, retrying on ${port + 1}`);
          tryListen(port + 1);
          return;
        }
        reject(error);
      });

      server.once("listening", () => resolve(port));
      server.listen(port);
    };

    tryListen(preferredPort);
  });
}

function sanitizeLimit(value) {
  const parsed = Number(value || 100);
  return Math.min(Math.max(parsed, 1), MAX_LOG_LIMIT);
}

function flattenArray(value) {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((item) => (Array.isArray(item) ? flattenArray(item) : [item]));
}

function extractVectorFieldFromIndex(indexDoc) {
  const candidates = [
    ...(Array.isArray(indexDoc?.latestDefinition?.fields) ? indexDoc.latestDefinition.fields : []),
    ...(Array.isArray(indexDoc?.definition?.fields) ? indexDoc.definition.fields : []),
    ...(Array.isArray(indexDoc?.latestDefinition?.mappings?.fields)
      ? indexDoc.latestDefinition.mappings.fields
      : []),
    ...(Array.isArray(indexDoc?.definition?.mappings?.fields) ? indexDoc.definition.mappings.fields : [])
  ];

  const normalized = flattenArray(candidates);
  return normalized.find((field) => field?.type === "vector" || field?.type === "knnVector") || null;
}

async function getVectorIndexStatus() {
  const expectedDimensions = getExpectedEmbeddingDimensions();
  const embeddingMode = isOpenAIEmbeddingEnabled() ? "openai-api" : "local-fallback";

  if (!isMongoReady()) {
    return {
      ok: true,
      configuredIndex: VECTOR_INDEX_NAME,
      exists: false,
      status: "offline",
      expectedDimensions,
      embeddingMode,
      message: "MongoDB is offline; vector search will resume after the database reconnects."
    };
  }

  try {
    const cursor = EventLog.collection.listSearchIndexes();
    const indexes = await cursor.toArray();
    const matched = indexes.find((idx) => idx?.name === VECTOR_INDEX_NAME);

    if (!matched) {
      return {
        ok: true,
        configuredIndex: VECTOR_INDEX_NAME,
        exists: false,
        status: "missing",
        expectedDimensions,
        embeddingMode,
        message: `Vector index \"${VECTOR_INDEX_NAME}\" is missing. Create Atlas Vector Search index on EventLog.vectorEmbedding.`
      };
    }

    const vectorField = extractVectorFieldFromIndex(matched);
    const configuredDimensions = Number(vectorField?.numDimensions || 0) || null;
    const vectorPath = vectorField?.path || "vectorEmbedding";
    const dimensionsMatch = configuredDimensions === expectedDimensions;

    return {
      ok: true,
      configuredIndex: VECTOR_INDEX_NAME,
      exists: true,
      status: dimensionsMatch ? "ready" : "mismatch",
      expectedDimensions,
      configuredDimensions,
      dimensionsMatch,
      embeddingMode,
      vectorPath,
      message: dimensionsMatch
        ? `Vector index \"${VECTOR_INDEX_NAME}\" is ready (${configuredDimensions} dims).`
        : `Vector index \"${VECTOR_INDEX_NAME}\" dimension mismatch. Expected ${expectedDimensions}, found ${configuredDimensions}.`
    };
  } catch (error) {
    // Check if this is a local MongoDB that doesn't support Vector Search
    const isLocalMongoError = error.message?.includes("Atlas") || 
                              error.message?.includes("AtlasCLI") ||
                              error.message?.includes("atlas-search");
    
    if (isLocalMongoError) {
      return {
        ok: true,
        configuredIndex: VECTOR_INDEX_NAME,
        exists: false,
        status: "local-mongodb",
        expectedDimensions,
        embeddingMode,
        message: "Local MongoDB detected. Vector search is only available with MongoDB Atlas. System will operate with fallback embeddings."
      };
    }

    return {
      ok: false,
      configuredIndex: VECTOR_INDEX_NAME,
      exists: false,
      status: "unknown",
      expectedDimensions,
      embeddingMode,
      message: "Unable to verify vector index status",
      error: error.message
    };
  }
}

async function ensureVectorIndex() {
  if (!isMongoReady()) {
    return;
  }

  const expectedDimensions = getExpectedEmbeddingDimensions();
  const definition = {
    fields: [
      {
        type: "vector",
        path: "vectorEmbedding",
        numDimensions: expectedDimensions,
        similarity: "cosine"
      },
      {
        type: "filter",
        path: "eventType"
      }
    ]
  };

  await EventLog.collection.createSearchIndex({
    name: VECTOR_INDEX_NAME,
    type: "vectorSearch",
    definition
  });
}

function latestFrameBuffer() {
  if (!runtimeState.latestFrame) {
    return null;
  }
  try {
    return Buffer.from(runtimeState.latestFrame, "base64");
  } catch {
    return null;
  }
}

function toLegacyEventShape(log) {
  return {
    time: new Date(log?.timestamp || Date.now()).toISOString(),
    event: log?.eventType || "system",
    data: log?.data || {},
    severity: log?.severity || "info",
    message: log?.message || "Event received",
    source: log?.source || "worker",
    imageRef: log?.imageRef || null
  };
}

async function persistLog(payload) {
  const sceneText = payload?.eventType === "scene_description" ? extractSceneSearchText(payload) : "";
  let sceneVector = null;

  if (sceneText) {
    try {
      sceneVector = await createTextEmbedding(sceneText);
    } catch (error) {
      console.warn("[embed] failed to create scene embedding", error.message);
    }
  }

  const safePayload = {
    timestamp: payload?.timestamp ? new Date(payload.timestamp) : new Date(),
    eventType: payload?.eventType || "system",
    severity: payload?.severity || "info",
    source: payload?.source || "worker",
    message: payload?.message || "Event received",
    data: payload?.data || {},
    imageRef: payload?.imageRef || null,
    searchableText: sceneText || null,
    vectorEmbedding: sceneVector || undefined,
    embeddingModel: sceneVector ? getEmbeddingModelName() : null
  };

  if (sceneText) {
    safePayload.data = {
      ...(safePayload.data || {}),
      sceneDescription: safePayload.data?.sceneDescription || safePayload.data?.caption || sceneText,
      embeddingReady: Boolean(sceneVector)
    };
  }

  if (!isMongoReady()) {
    return createMemoryLogDocument(safePayload);
  }

  try {
    const doc = await EventLog.create(safePayload);
    return doc;
  } catch (error) {
    console.error("[db] failed to store event log", error.message);
    return createMemoryLogDocument(safePayload);
  }
}

function computeNarrativeStats(logs) {
  const stats = {
    humansDetected: 0,
    intruderEvents: 0,
    ocrEvents: 0,
    sceneEvents: 0,
    knownFaceEvents: 0,
    workerHealthEvents: 0,
    latestMessages: []
  };

  for (const entry of logs) {
    if (entry.eventType === "human_detection") {
      const count = Number(entry?.data?.count || 0);
      stats.humansDetected += Number.isNaN(count) ? 0 : count;
    }
    if (entry.eventType === "intruder") {
      stats.intruderEvents += 1;
    }
    if (entry.eventType === "ocr") {
      stats.ocrEvents += 1;
    }
    if (entry.eventType === "scene_description") {
      stats.sceneEvents += 1;
    }
    if (entry.eventType === "face_recognition") {
      stats.knownFaceEvents += 1;
    }
    if (entry.eventType === "system") {
      stats.workerHealthEvents += 1;
    }

    if (stats.latestMessages.length < 8 && entry.message) {
      stats.latestMessages.push(entry.message);
    }
  }

  return stats;
}

function pausedNarrative(reason) {
  return {
    summary: `Narrative paused: ${reason}`,
    riskTrend: "paused",
    keySignals: [],
    source: "system",
    lastUpdated: nowIso()
  };
}

async function generateNarrativeWithGroq(stats, recentLogs) {
  if (!GROQ_API_KEY) {
    throw new Error("GROQ_API_KEY is missing");
  }

  const promptContext = {
    environment: "single-camera robot surveillance platform",
    stats,
    recentEvents: recentLogs.slice(0, 8).map((item) => ({
      timestamp: item.timestamp,
      eventType: item.eventType,
      severity: item.severity,
      message: item.message,
      data: item.data
    }))
  };

  const response = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      temperature: 0.2,
      response_format: { type: "json_object" },
      messages: [
        {
          role: "system",
          content:
            "You are a security narrative engine. Return strict JSON with keys: summary, riskTrend, keySignals. summary max 2 concise sentences for command center operators. riskTrend must be stable|elevated|increasing|critical. keySignals must be array of short strings."
        },
        {
          role: "user",
          content: `Generate live threat narrative from this telemetry context: ${JSON.stringify(promptContext)}`
        }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(`Groq request failed with status ${response.status}`);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;

  if (!content) {
    throw new Error("Groq response did not include narrative content");
  }

  const parsed = JSON.parse(content);
  return {
    summary: parsed?.summary || "Narrative unavailable.",
    riskTrend: parsed?.riskTrend || "stable",
    keySignals: Array.isArray(parsed?.keySignals) ? parsed.keySignals.slice(0, 6) : [],
    source: "groq",
    lastUpdated: nowIso()
  };
}

async function updateThreatNarrative() {
  try {
    const visualEventTypes = ["human_detection", "intruder", "ocr", "scene_description", "face_recognition"];
    const recentLogs = isMongoReady()
      ? await EventLog.find({ eventType: { $in: visualEventTypes } })
          .sort({ timestamp: -1 })
          .limit(30)
          .lean()
      : memoryLogs.filter((entry) => visualEventTypes.includes(entry.eventType)).slice(0, 30);

    const now = Date.now();
    const lastFrameAtMs = runtimeState.streamStatus.lastFrameAt ? Date.parse(runtimeState.streamStatus.lastFrameAt) : 0;
    const hasFreshFrame = lastFrameAtMs > 0 && now - lastFrameAtMs <= Math.max(30, NARRATIVE_INTERVAL_SECONDS) * 2000;

    if (!runtimeState.streamStatus.cameraConnected || !hasFreshFrame) {
      const narrative = pausedNarrative("camera link is offline or stale");
      runtimeState.narrative = narrative;
      runtimeState.updatedAt = nowIso();
      io.to("frontends").emit("telemetry:narrative", narrative);
      return;
    }

    if (recentLogs.length === 0) {
      const narrative = pausedNarrative("no visual events captured in the active window");
      runtimeState.narrative = narrative;
      runtimeState.updatedAt = nowIso();
      io.to("frontends").emit("telemetry:narrative", narrative);
      return;
    }

    const stats = computeNarrativeStats(recentLogs);
    const narrative = await generateNarrativeWithGroq(stats, recentLogs);

    runtimeState.narrative = narrative;
    runtimeState.updatedAt = nowIso();

    io.to("frontends").emit("telemetry:narrative", narrative);
  } catch (error) {
    console.error("[narrative] update failed", error.message);
    const narrative = pausedNarrative("analysis unavailable; check Groq/API or camera stream");
    runtimeState.narrative = narrative;
    runtimeState.updatedAt = nowIso();
    io.to("frontends").emit("telemetry:narrative", narrative);
  }
}

function startNarrativeEngine() {
  if (narrativeTimer) {
    clearInterval(narrativeTimer);
  }

  const intervalMs = Math.max(30, NARRATIVE_INTERVAL_SECONDS) * 1000;
  updateThreatNarrative();
  narrativeTimer = setInterval(updateThreatNarrative, intervalMs);
}

app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json({ limit: "2mb" }));
app.use("/evidence", express.static(evidenceDirPath));

app.get("/api", (_req, res) => {
  res.json({
    service: "survillencebot-backend",
    status: "ok",
    endpoints: [
      "/api/health",
      "/api/state",
      "/api/status",
      "/api/logs",
      "/api/alerts",
      "/api/events",
      "/api/cameras",
      "/api/camera/select",
      "/api/control",
      "/api/start",
      "/api/stop",
      "/api/auto-mode",
      "/api/connect",
      "/api/detect-humans",
      "/api/recognize-faces",
      "/api/extract-text",
      "/api/describe-scene",
      "/api/frame",
      "/api/capture",
      "/api/evidence",
      "/api/evidence/:filename",
      "/api/narrative",
      "/api/search",
      "/api/vector-status",
      "/video_feed"
    ],
    time: nowIso()
  });
});

app.post("/api/search", handleSemanticSearch);

app.get("/api/vector-status", async (_req, res) => {
  const status = await getVectorIndexStatus();
  if (!status.ok) {
    console.error("[api] /api/vector-status error", status.error || status.message);
    return res.status(500).json(status);
  }
  return res.json(status);
});

app.get("/api/narrative", (_req, res) => {
  res.json({ narrative: runtimeState.narrative, time: nowIso() });
});

app.get("/api/status", async (_req, res) => {
  res.json({
    server: "running",
    camera: Boolean(runtimeState.streamStatus.cameraConnected),
    ai_loaded: runtimeState.workerOnline,
    surveillance_active: Boolean(runtimeState.modes.aiActive),
    events: await countLogs({}),
    workerOnline: runtimeState.workerOnline,
    frontendCount: runtimeState.frontendCount,
    time: nowIso()
  });
});

app.get("/api/health", async (_req, res) => {
  const mongoState = mongoose.connection.readyState;
  res.json({
    status: "ok",
    time: nowIso(),
    service: "survillencebot-backend",
    workerOnline: runtimeState.workerOnline,
    mongoState,
    frontendCount: runtimeState.frontendCount
  });
});

app.get("/api/state", (_req, res) => {
  res.json({
    state: runtimeState,
    time: nowIso()
  });
});

app.get("/api/cameras", (_req, res) => {
  res.json({
    cameras: runtimeState.cameraSources,
    selectedCameraId: runtimeState.selectedCameraId,
    selectedCamera: runtimeState.cameraSource,
    time: nowIso()
  });
});

app.post("/api/camera/update-location", async (req, res) => {
  const { cameraId, lat, lng } = req.body;
  if (!cameraId) return res.status(400).json({ error: "Missing cameraId" });

  try {
    const updated = await Camera.findOneAndUpdate(
      { id: cameraId },
      { lat: Number(lat), lng: Number(lng) },
      { new: true }
    );

    if (!updated) {
      return res.status(404).json({ error: "Camera not found in database" });
    }

    // Update runtime state
    const camIndex = runtimeState.cameraSources.findIndex(c => c.id === cameraId);
    if (camIndex !== -1) {
      runtimeState.cameraSources[camIndex].lat = Number(lat);
      runtimeState.cameraSources[camIndex].lng = Number(lng);
    }

    if (runtimeState.selectedCameraId === cameraId) {
      runtimeState.cameraSource.lat = Number(lat);
      runtimeState.cameraSource.lng = Number(lng);
    }
    
    runtimeState.updatedAt = nowIso();
    io.to("frontends").emit("state:update", runtimeState);
    return res.json({ success: true, message: "Location calibrated and saved to DB", camera: updated });
  } catch (err) {
    console.error("[api] Update location failed:", err.message);
    res.status(500).json({ error: "Database update failed" });
  }
});

app.post("/api/camera/select", (req, res) => {
  try {
    const requestedId = String(req.body?.cameraId || "").trim();
    let nextSource = null;

    if (requestedId) {
      nextSource = runtimeState.cameraSources.find((entry) => entry.id === requestedId) || null;
      if (!nextSource) {
        return res.status(404).json({ error: "Camera source not found" });
      }
    }

    if (!nextSource && req.body?.cameraSource) {
      nextSource = normalizeCameraSource(req.body.cameraSource, 0);
      if (!nextSource) {
        return res.status(400).json({ error: "Invalid cameraSource payload" });
      }

      const exists = runtimeState.cameraSources.some((entry) => entry.id === nextSource.id);
      if (!exists) {
        runtimeState.cameraSources = [nextSource, ...runtimeState.cameraSources];
      }
    }

    if (!nextSource) {
      return res.status(400).json({ error: "cameraId or cameraSource is required" });
    }

    runtimeState.selectedCameraId = nextSource.id;
    runtimeState.cameraSource = nextSource;
    runtimeState.updatedAt = nowIso();

    // Send only the selected camera to all workers so they stop other streams
    // and activate a single source (single-camera mode).
    io.to("workers").emit("control:update", {
      modes: runtimeState.modes,
      cameraSource: nextSource,
      cameraSources: [nextSource]
    });
    io.to("frontends").emit("state:update", runtimeState);

    return res.json({
      ok: true,
      selectedCameraId: runtimeState.selectedCameraId,
      selectedCamera: runtimeState.cameraSource
    });
  } catch (error) {
    console.error("[api] /api/camera/select error", error.message);
    return res.status(500).json({ error: "Failed to select camera" });
  }
});

app.get("/api/logs", async (req, res) => {
  try {
    const limit = sanitizeLimit(req.query.limit);
    const eventType = req.query.eventType;

    const filter = {};
    if (eventType) {
      filter.eventType = eventType;
    }

    const logs = await findLogs(filter, limit);

    res.json({ logs, count: logs.length, time: nowIso() });
  } catch (error) {
    console.error("[api] /api/logs error", error.message);
    res.status(500).json({ error: "Failed to fetch logs" });
  }
});

app.get("/api/alerts", async (req, res) => {
  try {
    const limit = sanitizeLimit(req.query.limit || 50);
    const logs = await findLogs({
      $or: [{ severity: { $in: ["warning", "critical"] } }, { eventType: "intruder" }]
    }, limit);

    const alerts = logs.map((log) => ({
      id: log?._id?.toString() || null,
      timestamp: new Date(log?.timestamp || Date.now()).toISOString(),
      eventType: log?.eventType || "alert",
      severity: log?.severity || "warning",
      message: log?.message || "Alert event",
      source: log?.source || "worker",
      data: log?.data || {},
      imageRef: log?.imageRef || null
    }));

    res.json({ alerts, count: alerts.length, time: nowIso() });
  } catch (error) {
    console.error("[api] /api/alerts error", error.message);
    res.status(500).json({ error: "Failed to fetch alerts" });
  }
});

app.get("/api/events", async (req, res) => {
  try {
    const limit = sanitizeLimit(req.query.limit || 100);
    const logs = await findLogs({}, limit);

    res.json({
      events: logs.map(toLegacyEventShape),
      count: logs.length,
      time: nowIso()
    });
  } catch (error) {
    console.error("[api] /api/events error", error.message);
    res.status(500).json({ error: "Failed to fetch events" });
  }
});

app.get("/api/frame", (_req, res) => {
  const buffer = latestFrameBuffer();
  if (!buffer) {
    return res.status(404).json({ error: "No frame available" });
  }

  res.setHeader("Content-Type", "image/jpeg");
  return res.send(buffer);
});

app.get("/video_feed", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "multipart/x-mixed-replace; boundary=frame",
    "Cache-Control": "no-cache, no-store, must-revalidate",
    Pragma: "no-cache",
    Expires: "0",
    Connection: "keep-alive"
  });

  const sendFrame = () => {
    const buffer = latestFrameBuffer();
    if (!buffer) {
      return;
    }
    res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${buffer.length}\r\n\r\n`);
    res.write(buffer);
    res.write("\r\n");
  };

  const timer = setInterval(sendFrame, 250);
  req.on("close", () => {
    clearInterval(timer);
  });
});

app.get("/api/evidence", async (_req, res) => {
  try {
    const entries = await fsPromises.readdir(evidenceDirPath, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort((a, b) => b.localeCompare(a));

    res.json({ files, count: files.length, basePath: "/evidence" });
  } catch (error) {
    console.error("[api] /api/evidence error", error.message);
    res.status(500).json({ error: "Failed to list evidence files" });
  }
});

app.get("/api/evidence/:filename", async (req, res) => {
  const unsafeName = req.params.filename || "";
  const safeName = path.basename(unsafeName);
  const fullPath = path.resolve(evidenceDirPath, safeName);

  if (!fullPath.startsWith(evidenceDirPath)) {
    return res.status(400).json({ error: "Invalid filename" });
  }

  try {
    await fsPromises.access(fullPath, fs.constants.R_OK);
    return res.sendFile(fullPath);
  } catch {
    return res.status(404).json({ error: "Evidence file not found" });
  }
});

app.post("/api/capture", async (_req, res) => {
  try {
    const buffer = latestFrameBuffer();
    if (!buffer) {
      return res.status(409).json({ error: "No live frame available to capture" });
    }

    const filename = `capture_${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`;
    const filePath = path.join(evidenceDirPath, filename);
    await fsPromises.writeFile(filePath, buffer);

    const logDoc = await persistLog({
      eventType: "capture",
      severity: "info",
      source: "backend",
      message: "Frame captured",
      data: { file: `/evidence/${filename}` },
      imageRef: `/evidence/${filename}`,
      timestamp: nowIso()
    });

    const outgoing = {
      id: logDoc?._id?.toString() || null,
      timestamp: nowIso(),
      eventType: "capture",
      severity: "info",
      source: "backend",
      message: "Frame captured",
      data: { file: `/evidence/${filename}` },
      imageRef: `/evidence/${filename}`
    };

    io.to("frontends").emit("telemetry:event", outgoing);

    return res.json({ ok: true, file: `/evidence/${filename}` });
  } catch (error) {
    console.error("[api] /api/capture error", error.message);
    return res.status(500).json({ error: "Failed to capture frame" });
  }
});

app.post("/api/connect", (_req, res) => {
  res.json({
    ok: true,
    connected: runtimeState.workerOnline,
    camera: runtimeState.streamStatus.cameraConnected,
    message: runtimeState.workerOnline
      ? "Worker is online. Camera connection handled by worker retry loop."
      : "Worker is offline. Start ai_worker.py to connect camera stream."
  });
});

app.post("/api/start", (_req, res) => {
  runtimeState.modes = {
    ...runtimeState.modes,
    aiActive: true
  };
  runtimeState.updatedAt = nowIso();
  io.to("workers").emit("control:update", getControlPayload());
  io.to("frontends").emit("state:update", runtimeState);
  res.json({ ok: true, surveillance_active: true, modes: runtimeState.modes });
});

app.post("/api/stop", (_req, res) => {
  runtimeState.modes = {
    ...runtimeState.modes,
    aiActive: false
  };
  runtimeState.updatedAt = nowIso();
  io.to("workers").emit("control:update", getControlPayload());
  io.to("frontends").emit("state:update", runtimeState);
  res.json({ ok: true, surveillance_active: false, modes: runtimeState.modes });
});

app.post("/api/auto-mode", (req, res) => {
  const explicitValue = req.body?.enabled;
  const nextAuto = typeof explicitValue === "boolean" ? explicitValue : !runtimeState.modes.aiActive;

  runtimeState.modes = nextAuto
    ? {
        ...runtimeState.modes,
        aiActive: true,
        humanCount: true,
        faceRec: true,
        ocr: true,
        describeScene: true
      }
    : {
        ...runtimeState.modes,
        aiActive: false,
        humanCount: false,
        faceRec: false,
        ocr: false,
        describeScene: false
      };
  runtimeState.updatedAt = nowIso();
  io.to("workers").emit("control:update", getControlPayload());
  io.to("frontends").emit("state:update", runtimeState);

  res.json({ ok: true, autoMode: nextAuto, modes: runtimeState.modes });
});

app.post("/api/detect-humans", async (_req, res) => {
  try {
    const personCount = Number(runtimeState.latestMetrics.people || 0);

    runtimeState.modes = { ...runtimeState.modes, aiActive: true, humanCount: true };
    runtimeState.updatedAt = nowIso();
    io.to("workers").emit("control:update", getControlPayload());

    await persistLog({
      eventType: "human_detection",
      severity: personCount > 0 ? "warning" : "info",
      source: "backend",
      message: personCount > 0 ? `Human presence detected: ${personCount}` : "Human detection requested",
      data: { count: personCount },
      timestamp: nowIso()
    });

    return res.json({ person_count: personCount, personCount, ok: true });
  } catch (error) {
    console.error("[api] /api/detect-humans error", error.message);
    return res.status(500).json({ error: "Failed to process human detection" });
  }
});

app.post("/api/recognize-faces", async (_req, res) => {
  try {
    const faces = Array.isArray(runtimeState.latestMetrics.faces) ? runtimeState.latestMetrics.faces : [];

    runtimeState.modes = { ...runtimeState.modes, aiActive: true, faceRec: true };
    runtimeState.updatedAt = nowIso();
    io.to("workers").emit("control:update", getControlPayload());

    await persistLog({
      eventType: "face_recognition",
      severity: faces.includes("Unknown") ? "critical" : "info",
      source: "backend",
      message: faces.length > 0 ? "Face recognition requested" : "Face recognition requested with no identities yet",
      data: { faces },
      timestamp: nowIso()
    });

    return res.json({ faces, unknown: faces.filter((f) => f === "Unknown").length, ok: true });
  } catch (error) {
    console.error("[api] /api/recognize-faces error", error.message);
    return res.status(500).json({ error: "Failed to process face recognition" });
  }
});

app.post("/api/extract-text", async (_req, res) => {
  try {
    const text = runtimeState.latestMetrics.ocrText || "";

    runtimeState.modes = { ...runtimeState.modes, aiActive: true, ocr: true };
    runtimeState.updatedAt = nowIso();
    io.to("workers").emit("control:update", getControlPayload());

    await persistLog({
      eventType: "ocr",
      severity: text ? "info" : "warning",
      source: "backend",
      message: text ? "OCR content extracted" : "OCR requested but no text found yet",
      data: { text },
      timestamp: nowIso()
    });

    return res.json({ text, ok: true });
  } catch (error) {
    console.error("[api] /api/extract-text error", error.message);
    return res.status(500).json({ error: "Failed to process OCR" });
  }
});

app.post("/api/describe-scene", async (_req, res) => {
  try {
    const description = runtimeState.latestMetrics.scene || "";

    runtimeState.modes = { ...runtimeState.modes, aiActive: true, describeScene: true };
    runtimeState.updatedAt = nowIso();
    io.to("workers").emit("control:update", getControlPayload());

    await persistLog({
      eventType: "scene_description",
      severity: description ? "info" : "warning",
      source: "backend",
      message: description ? "Scene description generated" : "Scene description requested but no output yet",
      data: { caption: description },
      timestamp: nowIso()
    });

    return res.json({ description, ok: true });
  } catch (error) {
    console.error("[api] /api/describe-scene error", error.message);
    return res.status(500).json({ error: "Failed to process scene description" });
  }
});

app.post("/api/control", (req, res) => {
  try {
    const nextModes = req.body?.modes;
    if (!nextModes || typeof nextModes !== "object") {
      return res.status(400).json({ error: "modes payload is required" });
    }

    runtimeState.modes = {
      ...runtimeState.modes,
      ...nextModes
    };
    runtimeState.updatedAt = nowIso();

    io.to("workers").emit("control:update", getControlPayload());
    io.to("frontends").emit("state:update", runtimeState);

    return res.json({ ok: true, modes: runtimeState.modes });
  } catch (error) {
    console.error("[api] /api/control error", error.message);
    return res.status(500).json({ error: "Failed to update control state" });
  }
});

app.use(express.static(frontendDistPath));

app.get("*", (req, res, next) => {
  if (req.path.startsWith("/api")) {
    return next();
  }

  return res.sendFile(path.join(frontendDistPath, "index.html"));
});

io.on("connection", (socket) => {
  const clientType = socket.handshake.query.clientType || "frontend";

  if (clientType === "worker") {
    socket.join("workers");
    runtimeState.workerOnline = true;
    runtimeState.updatedAt = nowIso();
    console.info(`[ws] worker connected ${socket.id}`);
  } else {
    socket.join("frontends");
    runtimeState.frontendCount += 1;
    runtimeState.updatedAt = nowIso();
    console.info(`[ws] frontend connected ${socket.id}`);
  }

  socket.emit("state:init", runtimeState);
  io.to("frontends").emit("state:update", runtimeState);
  if (clientType === "worker") {
    socket.emit("control:update", getControlPayload());
  }

  socket.on("control:update", (payload) => {
    try {
      const nextModes = payload?.modes && typeof payload.modes === "object" ? payload.modes : payload;
      const nextCamera = payload?.cameraSource;

      if (nextModes && typeof nextModes === "object") {
        runtimeState.modes = { ...runtimeState.modes, ...nextModes };
      }

      if (nextCamera) {
        const normalized = normalizeCameraSource(nextCamera, 0);
        if (normalized) {
          runtimeState.cameraSource = normalized;
          runtimeState.selectedCameraId = normalized.id;
          const exists = runtimeState.cameraSources.some((entry) => entry.id === normalized.id);
          if (!exists) {
            runtimeState.cameraSources = [normalized, ...runtimeState.cameraSources];
          }
        }
      }

      runtimeState.updatedAt = nowIso();
      // Single-camera mode: only send the currently selected camera to workers
      const activeSource = runtimeState.cameraSource;
      io.to("workers").emit("control:update", {
        modes: runtimeState.modes,
        cameraSource: activeSource,
        cameraSources: activeSource ? [activeSource] : runtimeState.cameraSources.slice(0, 1)
      });
      io.to("frontends").emit("state:update", runtimeState);
    } catch (error) {
      console.error("[ws] control:update failed", error.message);
    }
  });

  socket.on("worker:frame", (payload) => {
    const cid = payload?.cameraId || runtimeState.selectedCameraId || "default";

    runtimeState.frames[cid] = payload?.frame || null;
    runtimeState.metrics[cid] = {
      ...(runtimeState.metrics[cid] || {}),
      ...(payload?.metrics || {})
    };
    runtimeState.streamStatuses[cid] = {
      cameraConnected: Boolean(payload?.metrics?.cameraConnected ?? true),
      lastFrameAt: nowIso(),
      source: "worker"
    };

    if (cid === runtimeState.selectedCameraId || !runtimeState.latestFrame) {
      runtimeState.latestFrame = payload?.frame || null;
      runtimeState.latestMetrics = runtimeState.metrics[cid];
      runtimeState.streamStatus = runtimeState.streamStatuses[cid];
    }
    
    runtimeState.updatedAt = nowIso();

    io.to("frontends").emit("telemetry:frames", {
      frames: runtimeState.frames,
      metrics: runtimeState.metrics,
      streamStatuses: runtimeState.streamStatuses,
      updatedAt: runtimeState.updatedAt
    });

    io.to("frontends").emit("telemetry:frame", {
      frame: runtimeState.latestFrame,
      metrics: runtimeState.latestMetrics,
      updatedAt: runtimeState.updatedAt
    });
  });

  socket.on("worker:status", (payload) => {
    const activeCamera = normalizeCameraSource(payload?.activeCamera, 0);
    const cid = payload?.cameraId || (activeCamera ? activeCamera.id : "default");

    if (activeCamera) {
      const exists = runtimeState.cameraSources.some((entry) => entry.id === activeCamera.id);
      if (!exists) {
        runtimeState.cameraSources = [activeCamera, ...runtimeState.cameraSources];
      }
      if (cid === runtimeState.selectedCameraId) {
        runtimeState.cameraSource = activeCamera;
      }
    }

    runtimeState.metrics[cid] = {
      ...(runtimeState.metrics[cid] || {}),
      ...(payload?.metrics || {})
    };
    runtimeState.streamStatuses[cid] = {
      cameraConnected: Boolean(payload?.cameraConnected),
      lastFrameAt: payload?.lastFrameAt || runtimeState.streamStatuses[cid]?.lastFrameAt,
      source: activeCamera?.label || "worker"
    };

    if (cid === runtimeState.selectedCameraId) {
      runtimeState.latestMetrics = runtimeState.metrics[cid];
      runtimeState.streamStatus = runtimeState.streamStatuses[cid];
    }

    runtimeState.updatedAt = nowIso();
    io.to("frontends").emit("state:update", runtimeState);
  });

  socket.on("worker:event", async (eventPayload) => {
    const document = await persistLog(eventPayload);

    const outgoing = {
      id: document?._id?.toString() || null,
      timestamp: eventPayload?.timestamp || nowIso(),
      eventType: eventPayload?.eventType || "system",
      severity: eventPayload?.severity || "info",
      source: eventPayload?.source || "worker",
      message: eventPayload?.message || "Event received",
      data: eventPayload?.data || {},
      imageRef: eventPayload?.imageRef || null
    };

    io.to("frontends").emit("telemetry:event", outgoing);
  });

  socket.on("disconnect", () => {
    if (clientType === "worker") {
      runtimeState.workerOnline = false;
      runtimeState.streamStatus.cameraConnected = false;
      runtimeState.updatedAt = nowIso();
      console.info(`[ws] worker disconnected ${socket.id}`);
    } else {
      runtimeState.frontendCount = Math.max(runtimeState.frontendCount - 1, 0);
      runtimeState.updatedAt = nowIso();
      console.info(`[ws] frontend disconnected ${socket.id}`);
    }

    io.to("frontends").emit("state:update", runtimeState);
  });
});

async function start() {
  try {
    try {
      await mongoose.connect(MONGO_URI);
      console.info(`[db] connected ${sanitizeMongoUri(MONGO_URI)}`);
      
      // Load and sync cameras
      const synced = await syncCamerasWithDb();
      runtimeState.cameraSources = synced;
      runtimeState.cameraSource = synced.find(c => c.id === runtimeState.selectedCameraId) || synced[0];
      runtimeState.selectedCameraId = runtimeState.cameraSource.id;
      
    } catch (dbError) {
      console.warn(`[db] unavailable, continuing in memory-only mode: ${dbError.message}`);
    }

    let vectorStatus = await getVectorIndexStatus();
    if (vectorStatus.status === "missing" && VECTOR_INDEX_AUTO_CREATE) {
      try {
        await ensureVectorIndex();
        console.info(`[boot] requested creation of vector index: ${VECTOR_INDEX_NAME}`);
      } catch (error) {
        const msg = `[boot] auto-create vector index failed: ${error.message}`;
        if (VECTOR_INDEX_STRICT_STARTUP) {
          throw new Error(`${msg}. Set VECTOR_INDEX_STRICT_STARTUP=false to continue without blocking.`);
        }
        console.warn(msg);
      }

      vectorStatus = await getVectorIndexStatus();
    }

    if (vectorStatus.status === "mismatch") {
      const msg = `[boot] vector index mismatch: expected ${vectorStatus.expectedDimensions}, found ${vectorStatus.configuredDimensions}`;
      if (VECTOR_INDEX_STRICT_STARTUP) {
        throw new Error(`${msg}. Set VECTOR_INDEX_STRICT_STARTUP=false to continue without blocking.`);
      }
      console.warn(msg);
    }
    if (vectorStatus.status === "missing") {
      const msg = `[boot] vector index missing: ${vectorStatus.configuredIndex}`;
      if (VECTOR_INDEX_STRICT_STARTUP) {
        throw new Error(`${msg}. Set VECTOR_INDEX_STRICT_STARTUP=false to continue without blocking.`);
      }
      console.warn(msg);
    }

    startNarrativeEngine();
    const listeningPort = await listenWithPortFallback(PORT, 10);
    console.info(`[api] server listening on http://localhost:${listeningPort}`);
  } catch (error) {
    console.error("[boot] failed to start backend", error.message);
    process.exit(1);
  }
}

start();
