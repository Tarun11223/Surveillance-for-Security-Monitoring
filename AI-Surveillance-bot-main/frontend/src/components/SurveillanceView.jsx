export default function SurveillanceView({ frame, metrics, healthState, label }) {
  const frameSrc = frame ? `data:image/jpeg;base64,${frame}` : null;
  const isLive = Boolean(frameSrc && metrics?.cameraConnected && healthState === "online");

  return (
    <section className="c2-cut relative overflow-hidden border border-c2-panelSoft bg-c2-panel shadow-c2">
      <div className="absolute inset-0 bg-gradient-to-br from-cyan-500/10 to-transparent" />

      <div className="relative flex h-[56vh] min-h-[360px] w-full items-center justify-center bg-c2-base">
        {frameSrc ? (
          <img src={frameSrc} alt="Live surveillance stream" className="h-full w-full object-cover" />
        ) : (
          <div className="text-center text-c2-dim">
            <p className="text-xs uppercase tracking-[0.3em]">Feed Status</p>
            <p className="mt-2 text-lg">Awaiting incoming stream frame</p>
          </div>
        )}

        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-c2-base via-transparent to-transparent" />

        <div className="absolute left-4 top-4 flex flex-col items-start gap-2">
          <div
            className={`flex items-center gap-2 rounded-full border bg-c2-base/70 px-3 py-1 text-xs uppercase tracking-[0.24em] backdrop-blur ${
              isLive ? "border-cyan-400/40 text-cyan-300" : "border-c2-red/40 text-c2-red"
            }`}
          >
            <span className={`h-2 w-2 rounded-full ${isLive ? "animate-pulse bg-cyan-300" : "bg-c2-red"}`} />
            {isLive ? "Live" : "Offline"}
          </div>
          {label && (
            <div className="rounded-full border border-c2-panelSoft/50 bg-c2-base/70 px-3 py-1 text-[10px] uppercase tracking-[0.15em] text-c2-dim backdrop-blur shadow-sm">
              {label}
            </div>
          )}
        </div>

        <div className="absolute bottom-4 left-4 right-4 grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatTile label="People" value={String(metrics.people || 0)} accent="cyan" />
          <StatTile label="Faces" value={String((metrics.faces || []).length)} accent="amber" />
          <StatTile label="Health" value={String(healthState || "unknown")} accent="cyan" />
          <StatTile label="Mode" value={metrics.scene ? "Scene+" : "Realtime"} accent="amber" />
        </div>
      </div>
    </section>
  );
}

function StatTile({ label, value, accent }) {
  const accentClass = accent === "amber" ? "text-amber-300 border-amber-400/35" : "text-cyan-300 border-cyan-400/35";

  return (
    <div className={`c2-cut border bg-c2-base/65 px-3 py-2 backdrop-blur ${accentClass}`}>
      <p className="text-[10px] uppercase tracking-[0.26em] text-c2-dim">{label}</p>
      <p className="mt-1 text-2xl font-semibold leading-none">{value}</p>
    </div>
  );
}
