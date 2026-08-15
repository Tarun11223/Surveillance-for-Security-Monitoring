import { useEffect, useMemo, useRef, useState } from "react";
import { createFrontendSocket } from "./lib/socket";
import C2Dashboard from "./components/C2Dashboard";
import { BACKEND_BASE_URL } from "./lib/backendUrl";

const MAX_TIMELINE_ITEMS = 120;

function normalizeEvent(event) {
  return {
    id: event.id || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    timestamp: event.timestamp || new Date().toISOString(),
    eventType: event.eventType || "system",
    severity: event.severity || "info",
    message: event.message || "System event",
    source: event.source || "worker",
    data: event.data || {},
    imageRef: event.imageRef || null
  };
}

function isLikelyBase64Image(value) {
  if (typeof value !== "string" || value.length < 64) {
    return false;
  }
  // Base64 strings can start with / or other characters.
  // We prioritize length and character set.
  if (value.startsWith("http://") || value.startsWith("https://")) {
    return false;
  }
  return /^[A-Za-z0-9+/=]+$/.test(value);
}

function isImageReference(value) {
  if (typeof value !== "string") return false;
  // Check for URLs, paths, or base64
  return value.startsWith("/") || value.startsWith("http://") || value.startsWith("https://") || isLikelyBase64Image(value);
}

function mapLegacyEventToTimeline(event) {
  return {
    id: `history-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    timestamp: event?.time || new Date().toISOString(),
    eventType: event?.event || "system",
    severity: event?.severity || "info",
    message: event?.message || "Historical event",
    source: event?.source || "backend",
    data: event?.data || {},
    imageRef: event?.imageRef || null,
    snapshotFrame: isImageReference(event?.imageRef) ? event.imageRef : null
  };
}

export default function App() {
  const socketRef = useRef(null);
  const frameRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [workerOnline, setWorkerOnline] = useState(false);
  const [frames, setFrames] = useState({});
  const [metrics, setMetrics] = useState({});
  const [streamStatuses, setStreamStatuses] = useState({});
  const [modes, setModes] = useState({
    aiActive: true,
    humanCount: true,
    faceRec: false,
    ocr: false,
    describeScene: false
  });
  const [timeline, setTimeline] = useState([]);
  const [narrative, setNarrative] = useState({
    summary: "Threat narrative engine booting...",
    riskTrend: "stable",
    keySignals: [],
    source: "bootstrap",
    lastUpdated: null
  });
  const [cameraSources, setCameraSources] = useState([]);
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [cameraSelectionBusy, setCameraSelectionBusy] = useState(false);

  const hasLiveFrame = Boolean(Object.values(frames).some(f => Boolean(f)));
  const canRunAiActions = connected && workerOnline;

  const createUiEvent = (message, severity = "info", data = {}) => ({
    id: `ui-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    timestamp: new Date().toISOString(),
    eventType: "system",
    severity,
    message,
    source: "frontend",
    data,
    imageRef: null,
    snapshotFrame: frameRef.current || null
  });

  const addUiEvent = (message, severity = "info", data = {}) => {
    setTimeline((prev) => [createUiEvent(message, severity, data), ...prev].slice(0, MAX_TIMELINE_ITEMS));
  };

  const callApi = async (path, method = "POST", body) => {
    const response = await fetch(`${BACKEND_BASE_URL}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });

    let payload = {};
    try {
      payload = await response.json();
    } catch {
      payload = {};
    }

    if (!response.ok) {
      throw new Error(payload?.error || `Request failed: ${path}`);
    }

    return payload;
  };

  const updateModes = async (nextModes) => {
    setModes(nextModes);
    try {
      await callApi("/api/control", "POST", { modes: nextModes });
    } catch (error) {
      addUiEvent(`Mode sync warning: ${error.message}`, "warning");
    }

    if (socketRef.current) {
      socketRef.current.emit("control:update", nextModes);
    }
  };

  useEffect(() => {
    const socket = createFrontendSocket();
    socketRef.current = socket;

    const preloadHistory = async () => {
      try {
        const response = await fetch(`${BACKEND_BASE_URL}/api/events?limit=80`);
        const payload = await response.json();
        if (!response.ok) {
          return;
        }

        const historical = Array.isArray(payload?.events) ? payload.events.map(mapLegacyEventToTimeline) : [];
        setTimeline(historical.slice(0, MAX_TIMELINE_ITEMS));
      } catch {
        // Keep dashboard functional even when history bootstrap fails.
      }
    };

    const preloadCameras = async () => {
      try {
        const response = await fetch(`${BACKEND_BASE_URL}/api/cameras`);
        if (!response.ok) {
          return;
        }
        const payload = await response.json();
        setCameraSources(Array.isArray(payload?.cameras) ? payload.cameras : []);
        setSelectedCameraId(String(payload?.selectedCameraId || ""));
      } catch {
        // Keep dashboard functional if camera list endpoint is unavailable.
      }
    };

    void preloadHistory();
    void preloadCameras();

    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));

    socket.on("state:init", (payload) => {
      setWorkerOnline(Boolean(payload?.workerOnline));
      setModes((prev) => ({ ...prev, ...(payload?.modes || {}) }));
      setMetrics((prev) => ({ ...prev, ...(payload?.metrics || {}) }));
      setFrames((prev) => ({ ...prev, ...(payload?.frames || {}) }));
      setStreamStatuses((prev) => ({ ...prev, ...(payload?.streamStatuses || {}) }));
      if (Array.isArray(payload?.cameraSources)) {
        setCameraSources(payload.cameraSources);
      }
      if (payload?.selectedCameraId) {
        setSelectedCameraId(String(payload.selectedCameraId));
      }
      if (payload?.narrative) {
        setNarrative(payload.narrative);
      }
      // Ignore single frame fallback hook in new grid UI
    });

    socket.on("state:update", (payload) => {
      setWorkerOnline(Boolean(payload?.workerOnline));
      setModes((prev) => ({ ...prev, ...(payload?.modes || {}) }));
      setMetrics((prev) => ({ ...prev, ...(payload?.metrics || {}) }));
      setFrames((prev) => ({ ...prev, ...(payload?.frames || {}) }));
      setStreamStatuses((prev) => ({ ...prev, ...(payload?.streamStatuses || {}) }));
      if (Array.isArray(payload?.cameraSources)) {
        setCameraSources(payload.cameraSources);
      }
      if (payload?.selectedCameraId) {
        setSelectedCameraId(String(payload.selectedCameraId));
      }
      if (payload?.narrative) {
        setNarrative(payload.narrative);
      }
      // Rely on array iteration in dashboard instead of latestFrame
    });

    socket.on("telemetry:frames", (payload) => {
      if (payload?.frames) {
        setFrames((prev) => ({ ...prev, ...payload.frames }));
        const latestFrame = Object.values(payload.frames).find(Boolean);
        if (latestFrame) frameRef.current = latestFrame;
      }
      if (payload?.metrics) setMetrics((prev) => ({ ...prev, ...payload.metrics }));
      if (payload?.streamStatuses) setStreamStatuses((prev) => ({ ...prev, ...payload.streamStatuses }));
    });

    socket.on("telemetry:event", (eventPayload) => {
      const normalized = {
        ...normalizeEvent(eventPayload),
        snapshotFrame: isImageReference(eventPayload?.imageRef)
          ? eventPayload.imageRef
          : frameRef.current || null
      };
      setTimeline((prev) => [normalized, ...prev].slice(0, MAX_TIMELINE_ITEMS));
    });

    socket.on("telemetry:narrative", (payload) => {
      if (payload) {
        setNarrative(payload);
      }
    });

    return () => {
      socket.close();
    };
  }, []);

  const healthState = useMemo(() => {
    if (!connected) return "offline";
    if (!workerOnline) return "degraded";
    return "online";
  }, [connected, workerOnline]);

  const onModeToggle = async (key) => {
    const next = { ...modes, [key]: !modes[key] };
    await updateModes(next);
  };

  const onStart = async () => {
    try {
      await callApi("/api/start");
      addUiEvent("Surveillance started", "info");
    } catch (error) {
      addUiEvent(`Start failed: ${error.message}`, "warning");
    }
  };

  const onStop = async () => {
    try {
      await callApi("/api/stop");
      addUiEvent("Surveillance stopped", "warning");
    } catch (error) {
      addUiEvent(`Stop failed: ${error.message}`, "warning");
    }
  };

  const onAutoMode = async () => {
    try {
      const next = !modes.aiActive;
      await callApi("/api/auto-mode", "POST", { enabled: next });
      addUiEvent(`Auto mode ${next ? "enabled" : "disabled"}`, next ? "info" : "warning");
    } catch (error) {
      addUiEvent(`Auto mode failed: ${error.message}`, "warning");
    }
  };

  const onCapture = async () => {
    try {
      const payload = await callApi("/api/capture");
      addUiEvent("Frame captured", "info", { file: payload?.file || null });
    } catch (error) {
      addUiEvent(`Capture failed: ${error.message}`, "warning");
    }
  };

  const onDetectHumans = async () => {
    if (!canRunAiActions) {
      addUiEvent("Human detection unavailable: worker is offline", "warning");
      return;
    }
    try {
      const payload = await callApi("/api/detect-humans");
      addUiEvent(`Human detection: ${payload?.personCount ?? payload?.person_count ?? 0} detected`, "info");
    } catch (error) {
      addUiEvent(`Human detection failed: ${error.message}`, "warning");
    }
  };

  const onRecognizeFaces = async () => {
    if (!canRunAiActions) {
      addUiEvent("Face recognition unavailable: worker is offline", "warning");
      return;
    }
    try {
      const payload = await callApi("/api/recognize-faces");
      addUiEvent(`Face recognition: ${(payload?.faces || []).length} faces`, "info");
    } catch (error) {
      addUiEvent(`Face recognition failed: ${error.message}`, "warning");
    }
  };

  const onExtractText = async () => {
    if (!canRunAiActions) {
      addUiEvent("OCR unavailable: worker is offline", "warning");
      return;
    }
    try {
      const payload = await callApi("/api/extract-text");
      const preview = payload?.text ? String(payload.text).slice(0, 60) : "No text";
      addUiEvent(`OCR: ${preview}`, "info");
    } catch (error) {
      addUiEvent(`OCR failed: ${error.message}`, "warning");
    }
  };

  const onDescribeScene = async () => {
    if (!canRunAiActions) {
      addUiEvent("Scene analysis unavailable: worker is offline", "warning");
      return;
    }
    try {
      const payload = await callApi("/api/describe-scene");
      const preview = payload?.description ? String(payload.description).slice(0, 60) : "No scene description";
      addUiEvent(`Scene: ${preview}`, "info");
    } catch (error) {
      addUiEvent(`Scene analysis failed: ${error.message}`, "warning");
    }
  };

  const onSelectCamera = async (cameraId) => {
    const nextId = String(cameraId || "").trim();
    if (!nextId) {
      return;
    }

    setCameraSelectionBusy(true);
    try {
      const payload = await callApi("/api/camera/select", "POST", { cameraId: nextId });
      setSelectedCameraId(String(payload?.selectedCameraId || nextId));
      addUiEvent(`Camera source selected: ${payload?.selectedCamera?.label || nextId}`, "info");
    } catch (error) {
      addUiEvent(`Camera switch failed: ${error.message}`, "warning");
    } finally {
      setCameraSelectionBusy(false);
    }
  };

  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const isTyping =
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

      if (isTyping) {
        return;
      }

      const key = event.key.toLowerCase();
      if (key === " ") {
        event.preventDefault();
        if (modes.aiActive) {
          void onStop();
        } else {
          void onStart();
        }
      }
      if (key === "h") {
        event.preventDefault();
        void onDetectHumans();
      }
      if (key === "f") {
        event.preventDefault();
        void onRecognizeFaces();
      }
      if (key === "t") {
        event.preventDefault();
        void onExtractText();
      }
      if (key === "s") {
        event.preventDefault();
        void onDescribeScene();
      }
      if (key === "c") {
        event.preventDefault();
        void onCapture();
      }
      if (key === "a") {
        event.preventDefault();
        void onAutoMode();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [modes.aiActive]);

  return (
    <C2Dashboard
      frames={frames}
      metrics={metrics}
      streamStatuses={streamStatuses}
      modes={modes}
      timeline={timeline}
      liveFrame={frames[selectedCameraId] || null} // keep timeline capture default
      narrative={narrative}
      connected={connected}
      workerOnline={workerOnline}
      healthState={healthState}
      onModeToggle={onModeToggle}
      onStart={onStart}
      onStop={onStop}
      onAutoMode={onAutoMode}
      onCapture={onCapture}
      onDetectHumans={onDetectHumans}
      onRecognizeFaces={onRecognizeFaces}
      onExtractText={onExtractText}
      onDescribeScene={onDescribeScene}
      canRunAiActions={canRunAiActions}
      canCapture={hasLiveFrame}
      cameraSources={cameraSources}
      selectedCameraId={selectedCameraId}
      onSelectCamera={onSelectCamera}
      cameraSelectionBusy={cameraSelectionBusy}
    />
  );
}
