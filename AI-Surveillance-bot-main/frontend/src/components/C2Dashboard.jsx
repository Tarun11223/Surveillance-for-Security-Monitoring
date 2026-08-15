import SurveillanceView from "./SurveillanceView";
import OperationControl from "./OperationControl";
import TimelineLog from "./TimelineLog";
import SemanticSearch from "./SemanticSearch";
import AlertsEvidencePanel from "./AlertsEvidencePanel";
import MapTracker from "./MapTracker";

function getGridLayout(count) {
  if (count <= 1) return "grid-cols-1";
  if (count <= 4) return "grid-cols-1 md:grid-cols-2";
  if (count <= 9) return "grid-cols-1 md:grid-cols-2 lg:grid-cols-3";
  return "grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4";
}

export default function C2Dashboard({
  frames,
  metrics,
  streamStatuses,
  modes,
  timeline,
  liveFrame,
  narrative,
  connected,
  workerOnline,
  healthState,
  onModeToggle,
  onStart,
  onStop,
  onAutoMode,
  onCapture,
  onDetectHumans,
  onRecognizeFaces,
  onExtractText,
  onDescribeScene,
  canRunAiActions,
  canCapture,
  cameraSources,
  selectedCameraId,
  onSelectCamera,
  cameraSelectionBusy
}) {
  return (
    <main className="min-h-screen p-4 md:p-6">
      <section className="mx-auto max-w-[1600px] c2-grid rounded-2xl border border-c2-panelSoft/70 bg-c2-base/70 p-4 shadow-c2 md:p-6">
        <header className="mb-4 flex flex-col gap-4 border-b border-c2-panelSoft/80 pb-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Mission Control Surface</p>
            <h1 className="text-2xl font-semibold tracking-tight text-c2-text md:text-3xl">
              SurvillenceBot Command and Control
            </h1>
          </div>
          <div className="flex gap-3">
            <StatusChip label="Link" state={connected ? "online" : "offline"} />
            <StatusChip label="Worker" state={workerOnline ? "online" : "offline"} />
            <StatusChip label="Health" state={healthState} />
          </div>
        </header>

        <div className="grid gap-4 md:grid-cols-[1fr_380px] items-start">
          {/* TACTICAL GRID CONTAINER */}
          <div className="h-[75vh] min-h-[500px] overflow-y-auto pr-2 custom-scrollbar">
            <div className={`grid gap-4 ${getGridLayout(cameraSources.length)}`}>
              {cameraSources.length === 0 && (
                <SurveillanceView label="No Camera Configured" frame={null} metrics={{}} healthState="offline" />
              )}
              {cameraSources.map(cam => (
                <SurveillanceView 
                  key={cam.id} 
                  label={cam.label} 
                  frame={frames?.[cam.id] || null} 
                  metrics={metrics?.[cam.id] || {}} 
                  healthState={streamStatuses?.[cam.id]?.cameraConnected ? "online" : "offline"} 
                />
              ))}
            </div>
          </div>

          <OperationControl
            modes={modes}
            onModeToggle={onModeToggle}
            metrics={metrics}
            onStart={onStart}
            onStop={onStop}
            onAutoMode={onAutoMode}
            onCapture={onCapture}
            onDetectHumans={onDetectHumans}
            onRecognizeFaces={onRecognizeFaces}
            onExtractText={onExtractText}
            onDescribeScene={onDescribeScene}
            canRunAiActions={canRunAiActions}
            canCapture={canCapture}
            cameraSources={cameraSources}
            selectedCameraId={selectedCameraId}
            onSelectCamera={onSelectCamera}
            cameraSelectionBusy={cameraSelectionBusy}
          />
        </div>

        <ThreatNarrative narrative={narrative} />
        <MapTracker cameraSources={cameraSources} timeline={timeline} />
        <SemanticSearch />
        <AlertsEvidencePanel timeline={timeline} />

        <div className="mt-4">
          <TimelineLog items={timeline} liveFrame={liveFrame} />
        </div>
      </section>
    </main>
  );
}

function ThreatNarrative({ narrative }) {
  const trendStyle = {
    stable: "border-cyan-500/35 text-cyan-200",
    elevated: "border-amber-400/35 text-amber-200",
    increasing: "border-orange-400/40 text-orange-200",
    critical: "border-c2-red/45 text-c2-red"
  };

  const keySignals = Array.isArray(narrative?.keySignals) ? narrative.keySignals : [];

  return (
    <section className="mt-4 c2-cut border border-c2-panelSoft bg-c2-panel/70 p-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Threat Narrative Engine</p>
          <h3 className="text-lg font-semibold text-c2-text">Live Situation Summary</h3>
        </div>
        <div
          className={`c2-cut border px-3 py-1 text-xs uppercase tracking-[0.2em] ${
            trendStyle[narrative?.riskTrend] || trendStyle.stable
          }`}
        >
          Trend: {narrative?.riskTrend || "stable"}
        </div>
      </div>

      <p className="text-sm leading-relaxed text-c2-text">
        {narrative?.summary || "Narrative not available yet. Awaiting event telemetry."}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        {keySignals.length > 0 ? (
          keySignals.map((signal) => (
            <span
              key={signal}
              className="c2-cut border border-c2-panelSoft bg-c2-base/60 px-2 py-1 text-[11px] uppercase tracking-[0.14em] text-c2-dim"
            >
              {signal}
            </span>
          ))
        ) : (
          <span className="text-xs text-c2-dim">No key signals yet.</span>
        )}
      </div>

      <p className="mt-2 text-[11px] uppercase tracking-[0.2em] text-c2-dim">
        Source: {narrative?.source || "n/a"} | Updated: {narrative?.lastUpdated ? new Date(narrative.lastUpdated).toLocaleTimeString() : "--:--:--"}
      </p>
    </section>
  );
}

function StatusChip({ label, state }) {
  const styleMap = {
    online: "border-cyan-400/40 text-cyan-300",
    degraded: "border-amber-400/40 text-amber-300",
    offline: "border-c2-red/40 text-c2-red",
    booting: "border-c2-dim/40 text-c2-dim"
  };

  return (
    <div
      className={`c2-cut flex items-center gap-2 border bg-c2-panel/75 px-3 py-2 text-xs uppercase tracking-[0.2em] ${
        styleMap[state] || styleMap.booting
      }`}
    >
      <span className="inline-flex h-2 w-2 animate-logPulse rounded-full bg-current" />
      <span>{label}</span>
      <span>{state}</span>
    </div>
  );
}
