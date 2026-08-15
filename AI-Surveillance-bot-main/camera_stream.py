"""
Camera stream module for Raspberry Pi TCP socket streaming.
Stable version with reconnect and buffer safety.
"""

import socket
import pickle
import struct
import threading
import logging
import sys
from datetime import datetime
from typing import Any, Optional, Tuple

import cv2  # type: ignore
import numpy as np  # type: ignore

# NumPy pickles created on newer builds may reference `numpy._core`.
# Register compatible aliases so raw frame pickles can still be loaded here.
sys.modules.setdefault("numpy._core", np.core)  # type: ignore
sys.modules.setdefault("numpy._core.multiarray", np.core.multiarray)  # type: ignore

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


# ================================
# FRAME BUFFER
# ================================

class FrameBuffer:

    def __init__(self) -> None:
        self.frame: Optional[Any] = None
        self.timestamp: Optional[datetime] = None
        self.lock: threading.Lock = threading.Lock()

    def update(self, frame: Any) -> None:
        with self.lock:
            self.frame = frame
            self.timestamp = datetime.now()

    def get(self) -> Tuple[Optional[Any], Optional[datetime]]:
        with self.lock:
            return self.frame, self.timestamp

    def has_frame(self) -> bool:
        with self.lock:
            return self.frame is not None


# ================================
# RASPBERRY PI STREAM
# ================================

class RaspberryPiStream:

    def __init__(self, pi_address: str, pi_port: int) -> None:
        self.pi_address: str = pi_address
        self.pi_port: int = pi_port

        self.client_socket: Optional[socket.socket] = None
        self.frame_buffer: FrameBuffer = FrameBuffer()

        self.is_connected: bool = False
        self.is_running: bool = False

        self.stream_thread: Optional[threading.Thread] = None
        self.socket_timeout_seconds: int = 30

    def _decode_frame(self, frame_data: bytes) -> Optional[Any]:
        if not frame_data:
            return None

        # Support a more stable JPEG-byte stream from the Pi.
        if frame_data[:2] == b"\xff\xd8":  # type: ignore[index]
            jpeg_array = np.frombuffer(frame_data, dtype=np.uint8)  # type: ignore
            return cv2.imdecode(jpeg_array, cv2.IMREAD_COLOR)  # type: ignore

        # Backward-compatible fallback for the original pickle-based stream.
        return pickle.loads(frame_data)  # type: ignore


    # ================================
    # CONNECT
    # ================================

    def connect(self) -> bool:
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.settimeout(self.socket_timeout_seconds)
            sock.connect((self.pi_address, self.pi_port))
            self.client_socket = sock
            self.is_connected = True
            logger.info(f"Connected to Pi {self.pi_address}:{self.pi_port}")
            return True

        except Exception as e:
            logger.error(f"Connection failed: {e}")
            self.is_connected = False
            return False


    # ================================
    # DISCONNECT
    # ================================

    def disconnect(self) -> None:
        try:
            sock = self.client_socket
            if sock is not None:
                sock.close()
            self.client_socket = None
            self.is_connected = False
            logger.info("Disconnected from Pi")
        except Exception as e:
            logger.error(f"Disconnect error: {e}")


    # ================================
    # STREAM RECEIVER
    # ================================

    def _receive_frames(self) -> None:
        data: bytes = b""
        payload_size = struct.calcsize(">I")

        while self.is_running:  # type: ignore[attr-defined]
            try:
                if not self.is_connected:  # type: ignore[attr-defined]
                    logger.info("Attempting reconnect...")
                    if not self.connect():  # type: ignore[attr-defined]
                        data = b""
                        threading.Event().wait(1)
                        continue

                # receive frame size
                sock = self.client_socket  # type: ignore[attr-defined]
                while len(data) < payload_size:
                    if sock is None:
                        break
                    packet = sock.recv(4096)  # type: ignore[union-attr]
                    if not packet:
                        logger.warning("Stream closed by Pi")
                        self.disconnect()  # type: ignore[attr-defined]
                        break
                    data += packet  # type: ignore[operator]

                if not self.is_connected or len(data) < payload_size:  # type: ignore[attr-defined]
                    data = b""
                    continue

                packed_msg_size = data[:payload_size]
                data = data[payload_size:]
                msg_size = struct.unpack(">I", packed_msg_size)[0]

                if msg_size <= 0:
                    logger.warning("Received invalid frame size: %s", msg_size)
                    self.disconnect()  # type: ignore[attr-defined]
                    data = b""
                    continue

                # receive frame data
                sock = self.client_socket  # type: ignore[assignment]
                while len(data) < msg_size:
                    if sock is None:
                        break
                    packet = sock.recv(4096)  # type: ignore[union-attr]
                    if not packet:
                        logger.warning("Frame payload interrupted by Pi disconnect")
                        self.disconnect()
                        break
                    data += packet

                if not self.is_connected or len(data) < msg_size:  # type: ignore[attr-defined]
                    data = b""
                    continue

                frame_data = data[:msg_size]
                data = data[msg_size:]

                # decode frame
                frame = self._decode_frame(frame_data)

                if frame is None:
                    logger.warning("Received empty frame payload")
                    continue

                self.frame_buffer.update(frame)

            except socket.timeout:
                logger.warning(
                    "Socket timeout while waiting for frame data from %s:%s",
                    self.pi_address,  # type: ignore[attr-defined]
                    self.pi_port,  # type: ignore[attr-defined]
                )
                self.disconnect()  # type: ignore[attr-defined]
                data = b""

            except Exception as e:
                logger.exception("Stream error while reading Pi frames: %s", e)
                self.disconnect()  # type: ignore[attr-defined]
                data = b""

        logger.info("Stream thread stopped")


    # ================================
    # START STREAM
    # ================================

    def start(self) -> bool:
        if self.is_running:
            logger.warning("Stream already running")
            return False

        if not self.connect():
            return False

        self.is_running = True
        t = threading.Thread(target=self._receive_frames, daemon=True)
        self.stream_thread = t
        t.start()
        logger.info("Stream started")
        return True


    # ================================
    # STOP STREAM
    # ================================

    def stop(self) -> None:
        self.is_running = False
        t = self.stream_thread
        if t is not None:
            t.join(timeout=3)
        self.stream_thread = None
        self.disconnect()
        logger.info("Stream stopped")


    # ================================
    # GET FRAME
    # ================================

    def get_latest_frame(self) -> Tuple[Optional[Any], Optional[datetime]]:
        return self.frame_buffer.get()

    def has_frame(self) -> bool:
        return self.frame_buffer.has_frame()


    # ================================
    # SAVE FRAME
    # ================================

    def save_frame(self, filename: str) -> bool:
        frame, _ = self.get_latest_frame()

        if frame is None:
            logger.warning("No frame available")
            return False

        try:
            cv2.imwrite(filename, frame)  # type: ignore
            logger.info(f"Frame saved {filename}")
            return True

        except Exception as e:
            logger.error(f"Save error: {e}")
            return False


# ================================
# GLOBAL INSTANCE
# ================================

_pi_stream: Optional[RaspberryPiStream] = None


def initialize_stream(pi_address: str = "10.207.140.35", pi_port: int = 8485) -> RaspberryPiStream:
    global _pi_stream
    _pi_stream = RaspberryPiStream(pi_address, pi_port)
    return _pi_stream


def get_stream() -> Optional[RaspberryPiStream]:
    return _pi_stream
