"""
Pi Camera TCP Server — threaded design
- Background thread captures frames continuously so cap.read() never blocks the server
- Main thread accepts clients and streams the latest frame to each
- Multiple reconnects work reliably even with slow GStreamer cameras
"""

import cv2  # type: ignore
import socket
import struct
import threading
import time

# ─── Shared frame buffer ────────────────────────────────────────────────────

class FrameBuffer:
    def __init__(self):
        self._frame = None
        self._lock  = threading.Lock()
        self._event = threading.Event()

    def put(self, frame):
        with self._lock:
            self._frame = frame
        self._event.set()
        self._event.clear()

    def get(self, timeout=2.0):
        """Block until a new frame is available or timeout expires."""
        self._event.wait(timeout)
        with self._lock:
            return self._frame


# ─── Camera reader thread ────────────────────────────────────────────────────

def camera_reader(buf: FrameBuffer, stop_evt: threading.Event):
    cap = cv2.VideoCapture(0)
    cap.set(cv2.CAP_PROP_FRAME_WIDTH,  640)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
    cap.set(cv2.CAP_PROP_FPS,          15)
    cap.set(cv2.CAP_PROP_BUFFERSIZE,    1)   # keep buffer small → low latency

    print("[PI] camera opened:", cap.isOpened())
    if not cap.isOpened():
        print("[PI] ERROR: Failed to open camera")
        stop_evt.set()
        return

    # Flush GStreamer pipeline before serving clients
    print("[PI] Warming up camera…")
    for _ in range(20):
        cap.read()
    print("[PI] Camera ready")

    while not stop_evt.is_set():
        ret, frame = cap.read()
        if not ret:
            print("[PI] Camera read failed — retrying…")
            time.sleep(0.1)
            continue
        buf.put(frame)

    cap.release()
    print("[PI] Camera reader stopped")


# ─── Client handler (one per connected client) ───────────────────────────────

def handle_client(client_sock: socket.socket, addr, buf: FrameBuffer, stop_evt: threading.Event):
    print(f"[PI] Client connected: {addr}")
    client_sock.settimeout(15)

    try:
        while not stop_evt.is_set():
            frame = buf.get(timeout=2.0)
            if frame is None:
                continue

            ok, encoded = cv2.imencode(
                ".jpg", frame,
                [int(cv2.IMWRITE_JPEG_QUALITY), 80]
            )
            if not ok:
                continue

            data    = encoded.tobytes()
            message = struct.pack(">I", len(data)) + data

            try:
                client_sock.sendall(message)
            except (BrokenPipeError, ConnectionResetError, socket.timeout, OSError):
                break

            time.sleep(0.066)   # ~15 fps

    finally:
        client_sock.close()
        print(f"[PI] Client disconnected: {addr}")


# ─── Server ──────────────────────────────────────────────────────────────────

class PiVideoServer:
    def __init__(self, host="0.0.0.0", port=8485):
        self.host = host
        self.port = port

    def start(self):
        stop_evt = threading.Event()
        buf      = FrameBuffer()

        # Start background camera reader
        reader = threading.Thread(target=camera_reader, args=(buf, stop_evt), daemon=True)
        reader.start()

        # Wait until the camera is warmed up (first frame available)
        print("[PI] Waiting for first frame…")
        frame = buf.get(timeout=30)
        if frame is None:
            print("[PI] ERROR: Camera did not produce a frame within 30 s")
            stop_evt.set()
            return

        server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        server_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        server_sock.bind((self.host, self.port))
        server_sock.listen(5)   # allow up to 5 queued connections
        print(f"[PI] Server listening at {self.host}:{self.port}")

        try:
            while True:
                try:
                    client_sock, addr = server_sock.accept()
                except OSError:
                    break

                # Each client runs in its own daemon thread so accept() never blocks
                t = threading.Thread(
                    target=handle_client,
                    args=(client_sock, addr, buf, stop_evt),
                    daemon=True
                )
                t.start()

        except KeyboardInterrupt:
            print("[PI] Shutting down…")
        finally:
            stop_evt.set()
            server_sock.close()


if __name__ == "__main__":
    PiVideoServer(host="0.0.0.0", port=8485).start()
