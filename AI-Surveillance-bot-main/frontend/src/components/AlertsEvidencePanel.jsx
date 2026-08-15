import { useEffect, useMemo, useState } from "react";
import { BACKEND_BASE_URL } from "../lib/backendUrl";

const ALERT_LIMIT = 25;
const EVIDENCE_LIMIT = 30;

function formatTime(value) {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return "--";
  }
}

function severityClass(severity) {
  if (severity === "critical") return "border-c2-red/45 text-c2-red";
  if (severity === "warning") return "border-amber-400/40 text-amber-200";
  return "border-cyan-500/35 text-cyan-200";
}

export default function AlertsEvidencePanel({ timeline }) {
  const [alerts, setAlerts] = useState([]);
  const [evidenceFiles, setEvidenceFiles] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const timelineAlerts = useMemo(() => {
    return (timeline || [])
      .filter((item) => item?.eventType === "intruder" || item?.severity === "warning" || item?.severity === "critical")
      .slice(0, ALERT_LIMIT)
      .map((item) => ({
        id: item.id,
        timestamp: item.timestamp,
        eventType: item.eventType,
        severity: item.severity,
        message: item.message,
        source: item.source,
        imageRef: item.imageRef || null
      }));
  }, [timeline]);

  useEffect(() => {
    let cancelled = false;

    const loadData = async () => {
      setLoading(true);
      setError("");
      try {
        const [alertsRes, evidenceRes] = await Promise.all([
          fetch(`${BACKEND_BASE_URL}/api/alerts?limit=${ALERT_LIMIT}`),
          fetch(`${BACKEND_BASE_URL}/api/evidence`)
        ]);

        const alertsPayload = await alertsRes.json().catch(() => ({}));
        const evidencePayload = await evidenceRes.json().catch(() => ({}));

        if (cancelled) {
          return;
        }

        if (alertsRes.ok) {
          setAlerts(Array.isArray(alertsPayload.alerts) ? alertsPayload.alerts : []);
        }

        if (evidenceRes.ok) {
          const files = Array.isArray(evidencePayload.files) ? evidencePayload.files.slice(0, EVIDENCE_LIMIT) : [];
          setEvidenceFiles(files);
        }

        if (!alertsRes.ok || !evidenceRes.ok) {
          setError("Some panel data could not be loaded.");
        }
      } catch {
        if (!cancelled) {
          setError("Unable to load alerts/evidence data.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    loadData();
    const interval = setInterval(loadData, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  const mergedAlerts = useMemo(() => {
    const fromApi = alerts || [];
    const fromTimeline = timelineAlerts || [];
    const dedup = new Map();

    for (const entry of [...fromTimeline, ...fromApi]) {
      const key = entry.id || `${entry.timestamp}-${entry.eventType}-${entry.message}`;
      if (!dedup.has(key)) {
        dedup.set(key, entry);
      }
    }

    return Array.from(dedup.values())
      .sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0))
      .slice(0, ALERT_LIMIT);
  }, [alerts, timelineAlerts]);

  return (
    <section className="mt-4 grid gap-4 md:grid-cols-2">
      <article className="c2-cut border border-c2-panelSoft bg-c2-panel/70 p-4 shadow-c2">
        <div className="mb-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Alert Feed</p>
            <h3 className="text-lg font-semibold text-c2-text">Active Security Alerts</h3>
          </div>
          {loading ? (
            <span className="text-[11px] uppercase tracking-[0.2em] text-c2-dim">Refreshing</span>
          ) : null}
        </div>

        {error ? (
          <div className="mb-3 c2-cut border border-c2-red/40 bg-c2-red/10 px-3 py-2 text-xs text-c2-red">{error}</div>
        ) : null}

        <div className="max-h-56 space-y-2 overflow-auto pr-1">
          {mergedAlerts.length === 0 ? (
            <p className="text-sm text-c2-dim">No alerts detected.</p>
          ) : (
            mergedAlerts.map((alert) => (
              <div key={alert.id || `${alert.timestamp}-${alert.message}`} className={`c2-cut border bg-c2-base/70 p-2 ${severityClass(alert.severity)}`}>
                <p className="text-sm font-medium">{alert.message || "Alert"}</p>
                <p className="mt-1 text-[11px] uppercase tracking-[0.14em] text-c2-dim">
                  {alert.eventType || "alert"} | {alert.source || "worker"}
                </p>
                <p className="text-[11px] uppercase tracking-[0.14em] text-c2-dim">{formatTime(alert.timestamp)}</p>
              </div>
            ))
          )}
        </div>
      </article>

      <article className="c2-cut border border-c2-panelSoft bg-c2-panel/70 p-4 shadow-c2">
        <div className="mb-3">
          <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Evidence Vault</p>
          <h3 className="text-lg font-semibold text-c2-text">Captured Frames</h3>
        </div>

        <div className="grid max-h-56 grid-cols-2 gap-2 overflow-auto pr-1 md:grid-cols-3">
          {evidenceFiles.length === 0 ? (
            <p className="col-span-full text-sm text-c2-dim">No evidence files available.</p>
          ) : (
            evidenceFiles.map((file) => {
              const src = `${BACKEND_BASE_URL}/api/evidence/${encodeURIComponent(file)}`;
              return (
                <a
                  key={file}
                  href={src}
                  target="_blank"
                  rel="noreferrer"
                  className="c2-cut block overflow-hidden border border-c2-panelSoft bg-c2-base/70"
                  title={file}
                >
                  <img src={src} alt={file} className="h-24 w-full object-cover" loading="lazy" />
                  <p className="truncate px-2 py-1 text-[10px] uppercase tracking-[0.12em] text-c2-dim">{file}</p>
                </a>
              );
            })
          )}
        </div>
      </article>
    </section>
  );
}
