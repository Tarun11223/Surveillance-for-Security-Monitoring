import { useState, useEffect, useRef } from "react";
import { MapContainer, TileLayer, Marker, Popup, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

// Fix default icon broken by webpack/vite
delete L.Icon.Default.prototype._getIconUrl;
L.Icon.Default.mergeOptions({
  iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
  iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
  shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
});

// Classic red drop pin (SVG) — matches Google Maps style
const redPinIcon = L.divIcon({
  className: "",
  html: `<svg width="36" height="48" viewBox="0 0 36 48" fill="none" xmlns="http://www.w3.org/2000/svg"
    style="filter:drop-shadow(0 3px 6px rgba(0,0,0,0.45))">
    <path d="M18 1C9.163 1 2 8.163 2 17c0 10.5 16 30 16 30S34 27.5 34 17C34 8.163 26.837 1 18 1z" fill="#E53935"/>
    <path d="M18 3.5C10.544 3.5 4.5 9.544 4.5 17c0 9 13.5 26 13.5 26S31.5 26 31.5 17C31.5 9.544 25.456 3.5 18 3.5z" fill="#EF5350"/>
    <circle cx="18" cy="17" r="7" fill="white" opacity="0.9"/>
    <circle cx="18" cy="17" r="4" fill="#E53935"/>
    <path d="M12 9 Q18 4 24 9" stroke="rgba(255,255,255,0.5)" stroke-width="2" fill="none" stroke-linecap="round"/>
  </svg>`,
  iconSize: [36, 48],
  iconAnchor: [18, 48],
  popupAnchor: [0, -48],
});

// Cyan camera pin for camera sources
function makeCamIcon(active) {
  const color = active ? "#22d3ee" : "#64748b";
  return L.divIcon({
    className: "",
    html: `<svg width="32" height="42" viewBox="0 0 32 42" fill="none" xmlns="http://www.w3.org/2000/svg"
      style="filter:drop-shadow(0 2px 5px rgba(0,0,0,0.5))">
      <path d="M16 1C8.268 1 2 7.268 2 15c0 9.5 14 26 14 26S30 24.5 30 15C30 7.268 23.732 1 16 1z" fill="${color}"/>
      <circle cx="16" cy="15" r="6" fill="#0f172a"/>
      <text x="16" y="19" text-anchor="middle" font-size="8" fill="${color}">📷</text>
    </svg>`,
    iconSize: [32, 42],
    iconAnchor: [16, 42],
    popupAnchor: [0, -42],
  });
}

// Recenter map when target changes
function FlyTo({ target }) {
  const map = useMap();
  const prev = useRef(null);
  useEffect(() => {
    if (!target || !map) return;
    const key = `${target.lat},${target.lng}`;
    if (key === prev.current) return;
    prev.current = key;
    map.flyTo([target.lat, target.lng], 16, { duration: 1.2 });
  }, [target, map]);
  return null;
}

const BACKEND_BASE_URL = import.meta.env.VITE_BACKEND_URL || "http://localhost:4000";

export default function MapTracker({ cameraSources = [], timeline = [] }) {
  const [selectedLocation, setSelectedLocation] = useState(null);
  const [address, setAddress] = useState("Resolving address...");
  const [loadingAddress, setLoadingAddress] = useState(false);
  const [autoFocus, setAutoFocus] = useState(true);
  const [mapType, setMapType] = useState("dark");
  const lastEventId = useRef(null);

  // Tile sources
  const tiles = {
    dark: {
      url: "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png",
      attr: '&copy; <a href="https://carto.com/">CARTO</a>',
    },
    satellite: {
      url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      attr: "Esri World Imagery",
    },
    street: {
      url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
      attr: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    },
  };

  // Init: browser geolocation or first camera
  useEffect(() => {
    if (selectedLocation) return;
    if ("geolocation" in navigator) {
      navigator.geolocation.getCurrentPosition(
        (pos) => setSelectedLocation({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          label: "Operator Core",
          id: "operator-core",
        }),
        () => {
          if (cameraSources.length > 0) setSelectedLocation({ ...cameraSources[0] });
        }
      );
    } else if (cameraSources.length > 0) {
      setSelectedLocation({ ...cameraSources[0] });
    }
  }, [cameraSources]);

  // Auto-focus on critical events
  useEffect(() => {
    if (!autoFocus || timeline.length === 0) return;
    const latest = timeline[0];
    if (latest.id === lastEventId.current) return;
    lastEventId.current = latest.id;
    const criticalTypes = ["human_detection", "face_recognition", "intruder", "person_detected"];
    if (criticalTypes.includes(latest.eventType)) trackEvent(latest);
  }, [timeline, autoFocus]);

  // Reverse geocode
  useEffect(() => {
    if (!selectedLocation) return;
    setLoadingAddress(true);
    fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${selectedLocation.lat}&lon=${selectedLocation.lng}`)
      .then((r) => r.json())
      .then((d) => { setAddress(d.display_name || "Street Vector Unknown"); setLoadingAddress(false); })
      .catch(() => { setAddress("Tactical Resolve Failed"); setLoadingAddress(false); });
  }, [selectedLocation]);

  const trackEvent = (event) => {
    const cid = event.cameraId || event.data?.cameraId || event.source;
    if (!cid || cid === "worker") return;
    const cam = cameraSources.find((c) =>
      String(c.id).toLowerCase() === String(cid).toLowerCase()
    );
    if (cam) setSelectedLocation({ ...cam });
  };

  const calibrateToOperator = () => {
    if (!("geolocation" in navigator)) return;
    setLoadingAddress(true);
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude, longitude } = pos.coords;
      const cid = selectedLocation?.id || "operator-core";
      setSelectedLocation((prev) => ({
        ...prev,
        lat: latitude,
        lng: longitude,
        label: "Operator Core",
        id: "operator-core",
      }));
      try {
        await fetch(`${BACKEND_BASE_URL}/api/camera/update-location`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cameraId: cid, lat: latitude, lng: longitude }),
        });
      } catch {}
      setLoadingAddress(false);
    });
  };

  const handleMarkerDragEnd = async (e, cameraId) => {
    const { lat, lng } = e.target.getLatLng();
    try {
      await fetch(`${BACKEND_BASE_URL}/api/camera/update-location`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cameraId, lat, lng }),
      });
    } catch (err) {
      console.error("[map] drag save failed:", err.message);
    }
  };

  const recentDetections = timeline
    .filter((t) => ["human_detection", "face_recognition", "intruder", "person_detected"].includes(t.eventType))
    .slice(0, 4);

  const center = selectedLocation
    ? [selectedLocation.lat, selectedLocation.lng]
    : [12.9716, 77.5946]; // Bengaluru default

  return (
    <section className="mt-4 c2-grid rounded-xl border border-c2-panelSoft/70 bg-c2-base/60 p-4 shadow-c2">
      {/* Header */}
      <div className="mb-4 flex flex-col gap-4 border-b border-c2-panelSoft/30 pb-4 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded border border-cyan-500/30 bg-cyan-500/10">
            <span className="h-2 w-2 animate-ping rounded-full bg-cyan-400" />
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-[0.2em] text-cyan-400">Tactical SDK Monitoring</p>
            <h3 className="text-lg font-semibold text-c2-text">Global Vector Matrix</h3>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={mapType}
            onChange={(e) => setMapType(e.target.value)}
            className="rounded border border-c2-panelSoft/50 bg-c2-panel px-3 py-1.5 text-[10px] uppercase tracking-widest text-c2-dim outline-none"
          >
            <option value="dark">Dark</option>
            <option value="satellite">Satellite</option>
            <option value="street">Street</option>
          </select>
          <label className="flex cursor-pointer items-center gap-2 text-[10px] uppercase tracking-wider text-c2-dim hover:text-cyan-300">
            <input type="checkbox" checked={autoFocus} onChange={() => setAutoFocus(!autoFocus)} className="accent-cyan-500" />
            Target Lock
          </label>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        {/* Map */}
        <div className="relative overflow-hidden rounded-lg border border-c2-panelSoft bg-black shadow-inner" style={{ height: 450 }}>
          <MapContainer
            center={center}
            zoom={15}
            style={{ height: "100%", width: "100%", background: "#0f172a" }}
            zoomControl={false}
          >
            <TileLayer url={tiles[mapType].url} attribution={tiles[mapType].attr} />
            <FlyTo target={selectedLocation} />

            {/* Camera source markers */}
            {cameraSources.map((cam) => (
              <Marker
                key={cam.id}
                position={[cam.lat, cam.lng]}
                icon={makeCamIcon(selectedLocation?.id === cam.id)}
                draggable={true}
                eventHandlers={{
                  click: () => setSelectedLocation({ ...cam }),
                  dragend: (e) => handleMarkerDragEnd(e, cam.id),
                }}
              >
                <Popup>{cam.label}</Popup>
              </Marker>
            ))}

            {/* Operator Core — red location pin */}
            {selectedLocation?.id === "operator-core" && (
              <Marker position={[selectedLocation.lat, selectedLocation.lng]} icon={redPinIcon}>
                <Popup>Operator Core</Popup>
              </Marker>
            )}
          </MapContainer>
        </div>

        {/* Sidebar */}
        <div className="flex flex-col gap-4">
          <div className="rounded-lg border border-cyan-500/20 bg-c2-base/40 p-4 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <p className="text-[10px] uppercase tracking-[0.2em] text-cyan-400">Current Vector</p>
              <button onClick={calibrateToOperator} className="text-[9px] uppercase font-bold text-amber-500 underline opacity-70 hover:opacity-100">
                Calibrate
              </button>
            </div>
            <p className="text-sm font-bold text-c2-text">{selectedLocation?.label || "Scanning..."}</p>
            <div className="mt-2 text-[11px] leading-relaxed text-c2-dim">
              {loadingAddress ? <span className="animate-pulse">Accessing satellite grid...</span> : address}
            </div>
          </div>

          <div className="flex-1 overflow-auto rounded-lg border border-c2-panelSoft/40 bg-c2-panel/20 p-3">
            <p className="mb-3 text-[10px] uppercase tracking-[0.2em] text-c2-dim">Target History</p>
            <div className="flex flex-col gap-2">
              {recentDetections.map((event) => (
                <button
                  key={event.id}
                  onClick={() => trackEvent(event)}
                  className="border border-c2-panelSoft/30 bg-c2-base/40 p-3 text-left transition-all hover:border-cyan-500/40 hover:bg-cyan-500/5"
                >
                  <div className="flex items-center justify-between text-[10px] mb-1">
                    <span className="font-bold text-amber-500">{event.eventType.replace("_", " ")}</span>
                    <span className="opacity-40">{new Date(event.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <div className="text-[11px] text-c2-text line-clamp-1 opacity-80">{event.message}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
