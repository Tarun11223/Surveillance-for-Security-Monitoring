const CONTROL_ITEMS = [
  {
    key: "aiActive",
    label: "AI Active",
    subtitle: "Enable pipeline orchestration"
  },
  {
    key: "humanCount",
    label: "Human Count",
    subtitle: "YOLOv8 person detection"
  },
  {
    key: "faceRec",
    label: "Face Rec",
    subtitle: "Known and unknown identity"
  },
  {
    key: "ocr",
    label: "OCR",
    subtitle: "Text extraction channel"
  },
  {
    key: "describeScene",
    label: "Describe Scene",
    subtitle: "BLIP semantic context"
  }
];

export default function OperationControl({
  modes,
  onModeToggle,
  metrics,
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
    <aside className="c2-cut border border-c2-panelSoft bg-c2-rail p-4 shadow-c2">
      <div className="mb-4">
        <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Operation Rails</p>
        <h2 className="mt-1 text-xl font-semibold text-c2-text">Control Matrix</h2>
      </div>

      <div className="mb-4 c2-cut border border-c2-panelSoft bg-c2-panel/70 p-3">
        <p className="text-[10px] uppercase tracking-[0.24em] text-c2-dim">Camera Source</p>
        <div className="mt-2 flex gap-2">
          <select
            value={selectedCameraId || ""}
            onChange={(event) => onSelectCamera(event.target.value)}
            disabled={cameraSelectionBusy || !Array.isArray(cameraSources) || cameraSources.length === 0}
            className="w-full rounded border border-c2-panelSoft bg-c2-base px-2 py-2 text-xs text-c2-text outline-none disabled:cursor-not-allowed disabled:opacity-50"
          >
            {(cameraSources || []).map((camera) => (
              <option key={camera.id} value={camera.id}>
                {camera.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onSelectCamera(selectedCameraId)}
            disabled={cameraSelectionBusy || !selectedCameraId}
            className="c2-cut border border-cyan-400/35 bg-cyan-500/15 px-3 py-2 text-[11px] uppercase tracking-[0.18em] text-cyan-200 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {cameraSelectionBusy ? "Switching" : "Connect"}
          </button>
        </div>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={onStart}
          className="c2-cut border border-cyan-400/40 bg-cyan-500/15 px-3 py-2 text-xs uppercase tracking-[0.18em] text-cyan-200"
        >
          Start
        </button>
        <button
          type="button"
          onClick={onStop}
          className="c2-cut border border-c2-red/40 bg-c2-red/10 px-3 py-2 text-xs uppercase tracking-[0.18em] text-c2-red"
        >
          Stop
        </button>
        <button
          type="button"
          onClick={onAutoMode}
          className="c2-cut border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-xs uppercase tracking-[0.18em] text-amber-200"
        >
          Auto Mode
        </button>
        <button
          type="button"
          onClick={onCapture}
          disabled={!canCapture}
          className="c2-cut border border-c2-panelSoft bg-c2-panel/70 px-3 py-2 text-xs uppercase tracking-[0.18em] text-c2-text disabled:cursor-not-allowed disabled:opacity-40"
        >
          Capture
        </button>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <ActionButton label="Human (H)" onClick={onDetectHumans} disabled={!canRunAiActions} />
        <ActionButton label="Face (F)" onClick={onRecognizeFaces} disabled={!canRunAiActions} />
        <ActionButton label="OCR (T)" onClick={onExtractText} disabled={!canRunAiActions} />
        <ActionButton label="Scene (S)" onClick={onDescribeScene} disabled={!canRunAiActions} />
      </div>

      <div className="mb-5 space-y-3">
        <p className="text-[10px] uppercase tracking-[0.26em] text-c2-dim font-bold underline">Intelligence Payload Status</p>
        <div className="grid grid-cols-1 gap-2">
          {CONTROL_ITEMS.filter(i => i.key !== 'aiActive').map((item) => {
            const isActive = Boolean(modes[item.key]);
            const camMetrics = metrics?.[selectedCameraId] || {};
            const lastVal = item.key === 'humanCount' ? camMetrics.people : 
                          item.key === 'faceRec' ? (camMetrics.faces || []).length :
                          item.key === 'ocr' ? (camMetrics.ocrText ? 1 : 0) :
                          item.key === 'describeScene' ? (camMetrics.scene ? 1 : 0) : 0;
            
            return (
              <div key={item.key} className="flex items-center justify-between border-b border-c2-panelSoft/30 pb-1">
                <span className={`text-[10px] uppercase tracking-widest ${isActive ? "text-cyan-300" : "text-c2-dim"}`}>
                  {item.label}
                </span>
                <div className="flex items-center gap-2">
                   <div className={`h-1 w-12 rounded-full ${isActive ? "bg-cyan-500/30" : "bg-c2-panelSoft/20"}`}>
                      <div className={`h-full rounded-full transition-all duration-500 ${isActive ? "bg-cyan-400 w-full shadow-cyanGlow" : "w-0"}`} />
                   </div>
                   <span className={`text-[9px] min-w-[20px] text-right ${isActive ? "text-cyan-200" : "text-c2-dim"}`}>
                      {isActive ? (lastVal > 0 ? "ACTV" : "SCAN") : "OFF"}
                   </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="space-y-3">
        {CONTROL_ITEMS.map((item) => {
          const active = Boolean(modes[item.key]);
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onModeToggle(item.key)}
              className={`c2-cut w-full border px-4 py-3 text-left transition-all duration-200 ${
                active
                  ? "border-cyan-400/45 bg-gradient-to-r from-cyan-500/20 to-c2-panelSoft/75 text-cyan-200 shadow-cyanGlow"
                  : "border-c2-panelSoft bg-c2-panel/70 text-c2-text hover:border-cyan-500/30"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm uppercase tracking-[0.16em]">{item.label}</span>
                <span className={`text-[11px] uppercase tracking-[0.2em] ${active ? "text-cyan-200" : "text-c2-dim"}`}>
                  {active ? "Armed" : "Standby"}
                </span>
              </div>
              <p className="mt-2 text-xs text-c2-dim">{item.subtitle}</p>
            </button>
          );
        })}
      </div>

      <div className="mt-5 c2-cut border border-c2-panelSoft bg-c2-panel/70 p-3">
        <p className="text-[10px] uppercase tracking-[0.26em] text-c2-dim">Telemetry Snippet</p>
        <p className="mt-2 text-sm text-c2-text">
          OCR: {metrics.ocrText ? metrics.ocrText.slice(0, 70) : "No text payload"}
        </p>
        <p className="mt-2 text-sm text-c2-text">
          Scene: {metrics.scene ? metrics.scene.slice(0, 70) : "Scene model idle"}
        </p>
      </div>
    </aside>
  );
}

function ActionButton({ label, onClick, disabled = false }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="c2-cut border border-c2-panelSoft bg-c2-panel/70 px-3 py-2 text-xs uppercase tracking-[0.16em] text-c2-text hover:border-cyan-500/35 disabled:cursor-not-allowed disabled:opacity-40"
    >
      {label}
    </button>
  );
}
