import { useEffect, useMemo, useRef, useState } from "react";
import { BACKEND_BASE_URL } from "../lib/backendUrl";

const ICON_BY_EVENT = {
  system: "SYS",
  human_detection: "HUM",
  face_recognition: "FAC",
  ocr: "OCR",
  scene_description: "SCN",
  intruder: "ALT",
  alert: "ALT",
  capture: "CAP"
};

const SEVERITY_STYLE = {
  info: "border-cyan-500/35 text-cyan-200",
  warning: "border-amber-400/35 text-amber-200",
  critical: "border-c2-red/45 text-c2-red"
};

const FILTERS = [
  { key: "all", label: "All" },
  { key: "intruder", label: "Intruder" },
  { key: "ocr", label: "OCR" },
  { key: "humans", label: "Humans" },
  { key: "system", label: "System" }
];

function mapEventFilter(eventType) {
  if (eventType === "intruder" || eventType === "alert") return "intruder";
  if (eventType === "ocr") return "ocr";
  if (eventType === "human_detection") return "humans";
  if (eventType === "system") return "system";
  return "all";
}

function formatTime(value) {
  try {
    return new Date(value).toLocaleTimeString();
  } catch {
    return "--:--:--";
  }
}

function playIntruderTone() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, now);
    oscillator.frequency.setValueAtTime(740, now + 0.16);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.22, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);

    oscillator.connect(gain);
    gain.connect(ctx.destination);

    oscillator.start(now);
    oscillator.stop(now + 0.37);

    oscillator.onended = () => ctx.close();
  } catch {
    // Keep alerting visual even if browser audio is blocked.
  }
}

export default function TimelineLog({ items, liveFrame }) {
  const [activeFilter, setActiveFilter] = useState("all");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const seenIntruders = useRef(new Set());

  const filteredItems = useMemo(() => {
    if (activeFilter === "all") {
      return items;
    }
    return items.filter((entry) => mapEventFilter(entry.eventType) === activeFilter);
  }, [items, activeFilter]);

  const criticalMode = useMemo(() => items.some((entry) => entry.eventType === "intruder"), [items]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [activeFilter]);

  useEffect(() => {
    if (filteredItems.length === 0) {
      setSelectedIndex(0);
      return;
    }
    if (selectedIndex >= filteredItems.length) {
      setSelectedIndex(0);
    }
  }, [filteredItems, selectedIndex]);

  useEffect(() => {
    if (!isPlaying || filteredItems.length < 2) return undefined;

    const id = setInterval(() => {
      setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
    }, 1200);

    return () => clearInterval(id);
  }, [isPlaying, filteredItems]);

  // Initialize seenIntruders with historical items on mount without playing tone
  useEffect(() => {
    if (items.length > 0) {
      for (const entry of items) {
        if (entry.eventType === "intruder") {
          seenIntruders.current.add(entry.id);
        }
      }
    }
  }, []); // Run once on mount

  // Play tone only for NEW intruder events
  useEffect(() => {
    for (const entry of items) {
      if (entry.eventType === "intruder" && !seenIntruders.current.has(entry.id)) {
        seenIntruders.current.add(entry.id);
        playIntruderTone();
      }
    }
  }, [items]);

  const selectedItem = filteredItems[selectedIndex] || null;
  const selectedSnapshot = selectedItem?.snapshotFrame || liveFrame || null;
  const selectedSnapshotSrc = useMemo(() => {
    if (!selectedSnapshot) {
      return null;
    }

    if (typeof selectedSnapshot !== "string") {
      return null;
    }

    // Prioritize full URLs
    if (selectedSnapshot.startsWith("http://") || selectedSnapshot.startsWith("https://")) {
      return selectedSnapshot;
    }

    // Heuristic: If it's a short string starting with /, it's likely a path.
    // If it's very long, it's almost certainly base64, even if it starts with /.
    if (selectedSnapshot.startsWith("/") && selectedSnapshot.length < 512) {
      return `${BACKEND_BASE_URL}${selectedSnapshot}`;
    }

    // Fallback for everything else: assume base64
    return `data:image/jpeg;base64,${selectedSnapshot}`;
  }, [selectedSnapshot]);

  return (
    <section
      className={`c2-cut border p-4 transition-colors ${
        criticalMode
          ? "border-c2-red/60 bg-gradient-to-b from-c2-red/10 to-c2-panel/75"
          : "border-c2-panelSoft bg-c2-panel/75"
      }`}
    >
      <div className="mb-3 flex items-end justify-between">
        <div>
          <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Incident Flow</p>
          <h3 className="text-lg font-semibold">Timeline</h3>
        </div>
        <div className="text-right">
          <p className="text-xs uppercase tracking-[0.2em] text-c2-dim">Live Log Stream</p>
          <p
            className={`text-[11px] uppercase tracking-[0.2em] ${
              criticalMode ? "text-c2-red" : "text-c2-dim"
            }`}
          >
            {criticalMode ? "Critical mode armed" : "Normal mode"}
          </p>
        </div>
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        {FILTERS.map((filter) => {
          const active = activeFilter === filter.key;
          return (
            <button
              key={filter.key}
              type="button"
              onClick={() => setActiveFilter(filter.key)}
              className={`c2-cut border px-3 py-1 text-xs uppercase tracking-[0.18em] transition-colors ${
                active
                  ? "border-cyan-400/45 bg-cyan-500/15 text-cyan-200"
                  : "border-c2-panelSoft bg-c2-base/60 text-c2-dim hover:text-c2-text"
              }`}
            >
              {filter.label}
            </button>
          );
        })}
      </div>

      <div className="mb-4 grid gap-3 md:grid-cols-[1.2fr_0.8fr]">
        <div className="c2-cut border border-c2-panelSoft bg-c2-base/70 p-2">
          <div className="mb-2 flex items-center justify-between">
            <p className="text-[11px] uppercase tracking-[0.2em] text-c2-dim">Incident Playback</p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedIndex((prev) => Math.max(prev - 1, 0))}
                className="c2-cut border border-c2-panelSoft bg-c2-panel px-2 py-1 text-xs text-c2-text"
                disabled={filteredItems.length === 0}
              >
                Prev
              </button>
              <button
                type="button"
                onClick={() => setIsPlaying((prev) => !prev)}
                className="c2-cut border border-cyan-500/30 bg-cyan-500/15 px-2 py-1 text-xs text-cyan-200"
                disabled={filteredItems.length < 2}
              >
                {isPlaying ? "Pause" : "Play"}
              </button>
              <button
                type="button"
                onClick={() => setSelectedIndex((prev) => Math.min(prev + 1, Math.max(filteredItems.length - 1, 0)))}
                className="c2-cut border border-c2-panelSoft bg-c2-panel px-2 py-1 text-xs text-c2-text"
                disabled={filteredItems.length === 0}
              >
                Next
              </button>
            </div>
          </div>

          <div className="relative h-44 overflow-hidden rounded border border-c2-panelSoft bg-c2-base">
            {selectedSnapshot ? (
              <img
                src={selectedSnapshotSrc}
                alt="Incident snapshot"
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-c2-dim">No snapshot available</div>
            )}
          </div>

          <input
            type="range"
            className="mt-3 w-full accent-cyan-400"
            min={0}
            max={Math.max(filteredItems.length - 1, 0)}
            value={Math.min(selectedIndex, Math.max(filteredItems.length - 1, 0))}
            onChange={(event) => setSelectedIndex(Number(event.target.value))}
            disabled={filteredItems.length === 0}
          />
        </div>

        <div className="c2-cut border border-c2-panelSoft bg-c2-base/70 p-3">
          <p className="text-[11px] uppercase tracking-[0.2em] text-c2-dim">Selected Incident</p>
          {selectedItem ? (
            <>
              <p className="mt-2 text-sm font-medium text-c2-text">{selectedItem.message}</p>
              <p className="mt-2 text-xs text-c2-dim">Type: {selectedItem.eventType}</p>
              <p className="text-xs text-c2-dim">Time: {formatTime(selectedItem.timestamp)}</p>
              <p className="text-xs text-c2-dim">Severity: {selectedItem.severity}</p>
            </>
          ) : (
            <p className="mt-2 text-sm text-c2-dim">No incident selected.</p>
          )}
        </div>
      </div>

      <div className="max-h-[32vh] overflow-auto pr-1">
        {filteredItems.length === 0 ? (
          <p className="text-sm text-c2-dim">No events yet. System is waiting for telemetry.</p>
        ) : (
          <ul className="space-y-2">
            {filteredItems.map((entry, index) => (
              <li key={entry.id} className="fade-in">
                <article
                  className={`c2-cut cursor-pointer border bg-c2-base/65 p-3 ${SEVERITY_STYLE[entry.severity] || SEVERITY_STYLE.info} ${
                    index === selectedIndex ? "ring-1 ring-cyan-400/40" : ""
                  }`}
                  onClick={() => setSelectedIndex(index)}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <span className="inline-flex min-w-10 justify-center rounded border border-current/40 px-2 py-1 text-[10px] uppercase tracking-[0.2em]">
                        {ICON_BY_EVENT[entry.eventType] || "EVT"}
                      </span>
                      <p className="text-sm font-medium">{entry.message}</p>
                    </div>
                    <time className="text-[11px] uppercase tracking-[0.2em] text-c2-dim">{formatTime(entry.timestamp)}</time>
                  </div>
                  <p className="mt-2 text-xs text-c2-dim">
                    Type: {entry.eventType} | Source: {entry.source}
                  </p>
                  {entry.data && Object.keys(entry.data).length > 0 ? (
                    <p className="mt-1 text-xs text-c2-dim">Meta: {JSON.stringify(entry.data).slice(0, 160)}</p>
                  ) : null}
                </article>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
