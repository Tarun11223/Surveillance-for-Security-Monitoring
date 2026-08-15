export const BACKEND_BASE_URL =
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_SOCKET_URL ||
  (window.location.port === "5173" ? "http://localhost:4000" : window.location.origin);
