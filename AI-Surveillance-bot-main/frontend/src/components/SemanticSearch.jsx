import { useEffect, useMemo, useState } from "react";
import { BACKEND_BASE_URL } from "../lib/backendUrl";

const API_BASE = BACKEND_BASE_URL;

function SearchThumbnail({ imageUrl, caption }) {
  const [failed, setFailed] = useState(false);

  const src = useMemo(() => {
    if (!imageUrl || typeof imageUrl !== "string") return null;
    
    // If it's a full URL
    if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
      return imageUrl;
    }
    
    // If it's a short path
    if (imageUrl.startsWith("/") && imageUrl.length < 512) {
      return `${BACKEND_BASE_URL}${imageUrl}`;
    }
    
    // If it's base64 or a data URI
    if (imageUrl.startsWith("data:")) {
      return imageUrl;
    }
    
    // Assume raw base64
    return `data:image/jpeg;base64,${imageUrl}`;
  }, [imageUrl]);

  if (!src || failed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 bg-c2-base px-3 text-center">
        <span className="text-[10px] uppercase tracking-[0.18em] text-c2-dim">Preview Unavailable</span>
        <span className="line-clamp-3 text-xs text-c2-text/80">{caption || "No thumbnail available for this frame."}</span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt="Matched frame"
      className="h-full w-full object-cover"
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

export default function SemanticSearch() {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [vectorStatus, setVectorStatus] = useState({
    status: "checking",
    exists: false,
    message: "Checking vector index..."
  });

  const canSubmit = useMemo(() => query.trim().length > 2 && !loading && vectorStatus.exists, [query, loading, vectorStatus.exists]);

  useEffect(() => {
    let cancelled = false;

    const loadVectorStatus = async () => {
      try {
        const response = await fetch(`${API_BASE}/api/vector-status`);
        const payload = await response.json();

        if (cancelled) {
          return;
        }

        if (!response.ok) {
          setVectorStatus({
            status: "unknown",
            exists: false,
            message: payload?.message || "Unable to validate vector index."
          });
          return;
        }

        setVectorStatus({
          status: payload?.status || "unknown",
          exists: Boolean(payload?.exists),
          message: payload?.message || "Vector index status unavailable"
        });
      } catch {
        if (!cancelled) {
          setVectorStatus({
            status: "unknown",
            exists: false,
            message: "Vector index check failed"
          });
        }
      }
    };

    loadVectorStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  const onSubmit = async (event) => {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }

    setLoading(true);
    setError("");

    try {
      const response = await fetch(`${API_BASE}/api/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim() })
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload?.hint || payload?.error || "Semantic search failed");
      }

      setResult(payload);
    } catch (err) {
      setError(err?.message || "Unable to complete semantic search.");
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  return (
    <section className="mt-4 c2-cut border border-c2-panelSoft bg-c2-panel/70 p-4 shadow-c2">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-[0.26em] text-c2-dim">Semantic Video Search</p>
          <h3 className="text-lg font-semibold text-c2-text">Ask The Footage</h3>
        </div>
        <div className="flex items-center gap-2">
          <span className="c2-cut border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-[11px] uppercase tracking-[0.2em] text-cyan-200">
            RAG + Vector
          </span>
          <span
            className={`c2-cut border px-3 py-1 text-[11px] uppercase tracking-[0.2em] ${
              vectorStatus.status === "offline"
                ? "border-amber-400/35 bg-amber-500/10 text-amber-200"
                : vectorStatus.exists
                ? "border-cyan-400/35 bg-cyan-500/10 text-cyan-200"
                : "border-c2-red/40 bg-c2-red/10 text-c2-red"
            }`}
            title={vectorStatus.message}
          >
            {vectorStatus.status === "offline"
              ? "Vector Search Offline"
              : vectorStatus.exists
                ? "Index Ready"
                : "Index Missing"}
          </span>
        </div>
      </div>

      {!vectorStatus.exists ? (
        <div
          className={`mb-3 c2-cut px-3 py-2 text-xs ${
            vectorStatus.status === "offline"
              ? "border border-amber-400/40 bg-amber-500/10 text-amber-200"
              : "border border-c2-red/40 bg-c2-red/10 text-c2-red"
          }`}
        >
          {vectorStatus.message}
        </div>
      ) : null}

      <form onSubmit={onSubmit} className="space-y-3">
        <div className="c2-cut border border-c2-panelSoft bg-c2-base/70 p-3">
          <label htmlFor="semantic-query" className="mb-2 block text-[11px] uppercase tracking-[0.2em] text-c2-dim">
            Operator Question
          </label>
          <textarea
            id="semantic-query"
            rows={2}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Did anyone hold a laptop near the entry gate?"
            className="w-full resize-none rounded-md border border-c2-panelSoft bg-c2-base px-3 py-2 text-sm text-c2-text outline-none focus:border-cyan-400/60"
          />
          <p className="mt-2 text-[11px] text-c2-dim">
            Try descriptive searches like <span className="text-cyan-200">"man holding phone"</span>, <span className="text-cyan-200">"person near gate"</span>, or <span className="text-cyan-200">"text on screen"</span>.
          </p>
        </div>

        <button
          type="submit"
          disabled={!canSubmit}
          className="c2-cut w-full border border-cyan-400/40 bg-gradient-to-r from-cyan-500/20 to-c2-panelSoft px-4 py-2 text-xs uppercase tracking-[0.18em] text-cyan-100 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {loading ? "Groq Is Analyzing Footage..." : vectorStatus.exists ? "Run Semantic Search" : "Vector Search Unavailable"}
        </button>
      </form>

      {error ? (
        <div className="mt-3 c2-cut border border-c2-red/40 bg-c2-red/10 px-3 py-2 text-sm text-c2-red">
          <p className="font-semibold">Search Error</p>
          <p className="mt-1 text-xs">{error}</p>
        </div>
      ) : null}

      {result ? (
        <div className="mt-4 space-y-3 fade-in">
          <div className="c2-cut border border-c2-panelSoft bg-c2-base/70 p-3">
            <p className="mb-1 text-[10px] uppercase tracking-[0.2em] text-c2-dim">Assistant Summary</p>
            <p className="text-sm leading-relaxed text-c2-text">{result.summary}</p>
            {result.count === 0 && (
              <p className="mt-2 text-[11px] text-c2-dim italic">
                No matching events found. Try a different search term or ensure the system has been running to collect scene data.
              </p>
            )}
          </div>

          {result.matches && result.matches.length > 0 ? (
            <div className="space-y-2">
              <p className="text-[10px] uppercase tracking-[0.2em] text-c2-dim">
                Matching Frames ({result.matches.length} result{result.matches.length !== 1 ? "s" : ""})
              </p>
              <div className="grid gap-3 md:grid-cols-3">
                {result.matches.map((match) => (
                  <article
                    key={match.id}
                    className="c2-cut border border-c2-panelSoft bg-c2-base/80 p-2"
                    title={match.sceneDescription}
                  >
                    <div className="mb-2 h-28 overflow-hidden rounded border border-c2-panelSoft bg-black/30">
                      <SearchThumbnail imageUrl={match.imageUrl} caption={match.sceneDescription} />
                    </div>
                    <p className="text-[10px] uppercase tracking-[0.16em]">
                      <span className="text-cyan-300">Type:</span> <span className="text-c2-dim">{match.eventType}</span>
                    </p>
                    <p className="text-[10px] uppercase tracking-[0.16em] text-c2-dim">
                      Vector confidence: {Number(match.score || 0).toFixed(3)}
                    </p>
                    <p className="mt-1 text-xs text-c2-text line-clamp-3">{match.sceneDescription || "No description."}</p>
                    <p className="mt-1 text-[10px] uppercase tracking-[0.16em] text-c2-dim">
                      Match terms: {match.matchedTerms?.length ? match.matchedTerms.join(", ") : "semantic only"}
                    </p>
                    <p className="mt-1 text-[10px] uppercase tracking-[0.16em] text-c2-dim">
                      {match.timestamp ? new Date(match.timestamp).toLocaleString() : "--"}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
