import { io } from "socket.io-client";
import { BACKEND_BASE_URL } from "./backendUrl";

export function createFrontendSocket() {
  return io(BACKEND_BASE_URL, {
    transports: ["websocket", "polling"],
    query: { clientType: "frontend" },
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    timeout: 30000
  });
}
