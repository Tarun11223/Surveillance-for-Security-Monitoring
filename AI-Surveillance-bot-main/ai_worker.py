#!/usr/bin/env python3
"""
Socket.io AI worker for SurvillenceBot.
Receives Pi camera frames, runs AI pipelines, and streams telemetry to the Node hub.
"""

import base64
import logging
import os
import re
import tempfile
import threading
import time
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple, Union

import cv2  # type: ignore
import socketio  # type: ignore

from ai_modules import initialize_ai  # type: ignore
from camera_stream import initialize_stream  # type: ignore
from config import (  # type: ignore
    EVIDENCE_DIR,
    PI_HOST,
    PI_PORT,
    PUSHBULLET_API_KEY,
    GROQ_API_KEY,
    GROQ_VISION_MODEL,
    YOLO_MODEL_PATH,
    YOLO_CONFIDENCE_THRESHOLD,
    CAMERA_TYPE,
    LOCAL_WEBCAM_INDEX,
    DETECTION_THROTTLE_SECONDS,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("ai_worker")


class LocalWebcamStream:
    def __init__(self, device_index=0):
        self.device_index: int = int(device_index)
        self.capture: Any = None
        self.frame: Any = None
        self.timestamp: Optional[datetime] = None
        self.is_running: bool = False
        self.thread: Optional[threading.Thread] = None
        self.lock = threading.Lock()

    def _reader_loop(self):
        while self.is_running:
            cap: Any = self.capture
            if cap is None or not cap.isOpened():
                time.sleep(0.2)
                continue

            ok, frame = cap.read()
            if not ok:
                time.sleep(0.05)
                continue

            with self.lock:
                self.frame = frame
                self.timestamp = datetime.utcnow()

            time.sleep(0.02)

    def start(self):
        if self.is_running:
            return True

        # Use DirectShow (CAP_DSHOW) on Windows to avoid MSMF errors like -1072873821
        backend = cv2.CAP_ANY
        if os.name == 'nt':
            backend = cv2.CAP_DSHOW
            logger.info("Using CAP_DSHOW backend on Windows")

        self.capture = cv2.VideoCapture(self.device_index + backend)
        
        # Optimization: Lower resolution/FPS can help with stability on some hardware
        # self.capture.set(cv2.CAP_PROP_FRAME_WIDTH, 640)
        # self.capture.set(cv2.CAP_PROP_FRAME_HEIGHT, 480)
        
        cap: Any = self.capture
        if not cap or not cap.isOpened():
            logger.warning(f"Failed to open camera with backend {backend}, falling back to CAP_ANY")
            self.capture = cv2.VideoCapture(self.device_index)
            cap = self.capture

        if not cap.isOpened():
            logger.error(f"Could not open camera device at index {self.device_index}")
            return False

        self.is_running = True
        thread = threading.Thread(target=self._reader_loop, daemon=True)
        self.thread = thread
        thread.start()
        return True

    def stop(self):
        self.is_running = False
        thread = self.thread
        self.thread = None
        if thread is not None:
            thread.join(timeout=2.0)

        if self.capture:
            try:
                cap: Any = self.capture
                cap.release()
            except Exception:
                pass
            self.capture = None

    def get_latest_frame(self):
        with self.lock:
            return self.frame, self.timestamp


class AIWorker:
    def __init__(self):
        self.server_url = os.getenv("NODE_HUB_URL", "http://localhost:4000")

        self.sio = socketio.Client(
            reconnection=True,
            reconnection_attempts=0,
            reconnection_delay=1,
            reconnection_delay_max=5,
            logger=False,
            engineio_logger=False,
        )

        self.streams: Dict[str, Any] = {}
        self.ai: Any = None
        self.running: bool = False
        self.worker_thread: Optional[threading.Thread] = None
        self.stream_lock = threading.Lock()
        self.stop_event = threading.Event()
        self.ai_init_lock = threading.Lock()
        self.ai_init_thread: Optional[threading.Thread] = None

        if CAMERA_TYPE == "local_webcam":
            self.camera_sources = [{
                "id": "local-webcam-0",
                "label": f"System Webcam ({LOCAL_WEBCAM_INDEX})",
                "type": "local_webcam",
                "deviceIndex": LOCAL_WEBCAM_INDEX,
            }]
        else:
            self.camera_sources = [{
                "id": "pi-default",
                "label": f"Raspberry Pi Camera ({PI_HOST}:{PI_PORT})",
                "type": "pi_tcp",
                "host": PI_HOST,
                "port": PI_PORT,
            }]

        self.modes_lock = threading.Lock()
        self.modes: Dict[str, Any] = {
            "aiActive": True,
            "humanCount": True,
            "faceRec": False,
            "ocr": False,
            "describeScene": False,
        }

        self.last_emit: Dict[str, float] = {
            "human_detection": 0.0,
            "intruder": 0.0,
            "ocr": 0.0,
            "scene_description": 0.0,
        }

        self.last_stream_retry: float = 0.0
        self.stream_retry_interval: float = 4.0
        self.last_detection_time: float = 0.0
        self.last_status_emit: float = 0.0
        self.status_emit_interval: float = 3.0
        self.last_hub_retry: float = 0.0
        self.hub_retry_interval: float = 5.0

        self._bind_events()

    def _bind_events(self):
        @self.sio.event
        def connect():
            logger.info("Connected to Node hub")
            self.emit_event(
                event_type="system",
                severity="info",
                message="AI worker connected",
                data={"server": self.server_url},
            )

        @self.sio.event
        def disconnect():
            logger.warning("Disconnected from Node hub")

        @self.sio.on("control:update")
        def on_control_update(payload):
            if isinstance(payload, dict):
                incoming_modes = payload.get("modes") if isinstance(payload.get("modes"), dict) else payload
                if isinstance(incoming_modes, dict):
                    with self.modes_lock:
                        self.modes.update(incoming_modes)

                camera_sources = payload.get("cameraSources")
                if isinstance(camera_sources, list):
                    self._apply_camera_sources(camera_sources)
                else:
                    camera_source = payload.get("cameraSource") if isinstance(payload.get("cameraSource"), dict) else None
                    if camera_source:
                        self._apply_camera_sources([camera_source])

                logger.info("Updated modes: %s", self.modes)

    def _build_stream(self, camera_source):
        source_type = str(camera_source.get("type") or "pi_tcp").strip()
        if source_type == "local_webcam":
            device_index = int(camera_source.get("deviceIndex") or 0)
            return LocalWebcamStream(device_index=device_index)

        host = str(camera_source.get("host") or PI_HOST).strip()
        port = int(camera_source.get("port") or PI_PORT)
        return initialize_stream(host, port)

    def _apply_camera_sources(self, incoming_sources):
        if not incoming_sources:
            return

        incoming_ids = [s.get("id") for s in incoming_sources if s.get("id")]

        with self.stream_lock:
            current_ids = list(self.streams.keys())
            # If same cameras are already running, skip — avoids tearing down a
            # Pi stream when the backend re-sends the list just for a mode toggle.
            if set(incoming_ids) == set(current_ids) and current_ids:
                self.camera_sources = incoming_sources
                return

            self.camera_sources = incoming_sources

            active_ids = []
            for src in self.camera_sources:
                cid = src.get("id")
                if not cid:
                    continue
                active_ids.append(cid)
                if cid not in self.streams:
                    logger.info(f"Starting new stream for camera {cid}")
                    stream = self._build_stream(src)
                    self.streams[cid] = stream
                    if self.running:
                        stream.start()

            for cid in list(self.streams.keys()):
                if cid not in active_ids:
                    logger.info(f"Stopping removed stream for camera {cid}")
                    try:
                        self.streams[cid].stop()
                    except Exception as e:
                        logger.warning(f"Error stopping stream {cid}: {e}")
                    self.streams.pop(cid, None)

    def emit_event(self, event_type: str, severity: str, message: str, data: Optional[Dict[str, Any]]=None, image_ref: Optional[str]=None, camera_id: Optional[str]=None):
        payload_data: Dict[str, Any] = data or {}
        if camera_id:
            payload_data["cameraId"] = camera_id
        
        payload = {
            "timestamp": datetime.utcnow().isoformat() + "Z",
            "eventType": event_type,
            "severity": severity,
            "message": message,
            "source": "worker",
            "data": payload_data,
            "imageRef": image_ref,
            "cameraId": camera_id
        }
        try:
            self.sio.emit("worker:event", payload)
        except Exception as exc:
            logger.warning("Event emit failed: %s", exc)

    def _encode_frame(self, frame):
        ok, buffer = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), 78])
        if not ok:
            return None
        return base64.b64encode(buffer).decode("ascii")

    def _save_temp_frame(self, frame, suffix):
        fd, path = tempfile.mkstemp(prefix="svb_", suffix=suffix)
        os.close(fd)
        cv2.imwrite(path, frame)
        return path

    def _save_evidence_frame(self, frame, prefix):
        os.makedirs(EVIDENCE_DIR, exist_ok=True)
        stamp_str = datetime.utcnow().strftime("%Y%m%d_%H%M%S_%f")
        stamp = "".join([c for i, c in enumerate(stamp_str) if i < len(stamp_str) - 3])
        filename = f"{prefix}_{stamp}.jpg"
        absolute = os.path.join(EVIDENCE_DIR, filename)
        cv2.imwrite(absolute, frame)
        return f"/evidence/{filename}"

    def _should_emit(self, key, cooldown_seconds):
        now = time.time()
        if now - self.last_emit[key] >= cooldown_seconds:
            self.last_emit[key] = now
            return True
        return False

    def _emit_worker_status(self, camera_connected, camera_id=None, source_dict=None):
        payload = {
            "cameraConnected": bool(camera_connected),
            "lastFrameAt": datetime.utcnow().isoformat() + "Z" if camera_connected else None,
            "activeCamera": source_dict or (self.camera_sources[0] if self.camera_sources else None),
            "cameraId": camera_id,
            "metrics": {
                "cameraConnected": bool(camera_connected),
                "health": "online" if camera_connected else "camera_offline",
            },
        }
        try:
            self.sio.emit("worker:status", payload)
        except Exception as exc:
            logger.warning("Status emit failed: %s", exc)

    def _notify(self, title, message, voice_message=None):
        try:
            notifier = getattr(self.ai, "notifications", None)
            if notifier:
                notifier.alert(title, message, voice_message=voice_message)
        except Exception as exc:
            logger.warning("Notification failed: %s", exc)

    def _sanitize_ocr_text(self, text):
        normalized = " ".join(str(text or "").split()).strip()
        if not normalized:
            return ""

        compact = normalized.replace(" ", "")
        if len(compact) < 4:
            return ""

        alnum_count = sum(ch.isalnum() for ch in compact)
        if alnum_count == 0:
            return ""

        if alnum_count / max(len(compact), 1) < 0.6:
            return ""

        tokens = [token for token in re.split(r"\s+", normalized) if token]
        meaningful_tokens = [
            token for token in tokens
            if len(re.sub(r"[^A-Za-z0-9]", "", token)) >= 3
        ]
        if not meaningful_tokens:
            return ""

        if len(set(compact.lower())) <= 2 and len(compact) >= 4:
            return ""

        return normalized

    def _modes_require_ai(self, modes):
        return bool(
            modes.get("aiActive", True)
            and (
                modes.get("humanCount", True)
                or modes.get("faceRec", False)
                or modes.get("ocr", False)
                or modes.get("describeScene", False)
            )
        )

    def _ensure_ai_initialized(self):
        if self.ai is not None:
            return True

        with self.ai_init_lock:
            if self.ai is not None:
                return True

            try:
                self.ai = initialize_ai(
                    yolo_path=YOLO_MODEL_PATH,
                    faces_dir="known_faces",
                    pushbullet_key=PUSHBULLET_API_KEY,
                    yolo_conf=YOLO_CONFIDENCE_THRESHOLD,
                    groq_key=GROQ_API_KEY,
                    groq_model=GROQ_VISION_MODEL,
                )
                logger.info("AI modules initialized")
                return True
            except Exception as exc:
                logger.exception("AI initialization failed: %s", exc)
                return False

    def _request_ai_initialization(self):
        if self.ai is not None:
            return

        with self.ai_init_lock:
            thread = self.ai_init_thread
            if thread and thread.is_alive():
                return

            thread = threading.Thread(
                target=self._ensure_ai_initialized,
                name="ai-init",
                daemon=True,
            )
            self.ai_init_thread = thread
            thread.start()
            logger.info("AI initialization scheduled")

    def _connect_to_hub(self):
        if self.sio.connected:
            return True

        try:
            self.sio.connect(
                f"{self.server_url}?clientType=worker",
                transports=["websocket"],
                wait_timeout=20,
                socketio_path="/socket.io",
                headers={"X-Worker": "survillencebot"},
                auth={"role": "worker"},
                namespaces=["/"],
            )
            return True
        except Exception as exc:
            logger.warning("Node hub connection failed: %s", exc)
            return False

    def _ensure_hub_connection(self, now=None):
        if self.sio.connected:
            return True

        current_time = now if now is not None else time.time()
        if current_time - self.last_hub_retry < self.hub_retry_interval:
            return False

        self.last_hub_retry = current_time
        logger.info("Retrying Node hub connection to %s", self.server_url)
        return self._connect_to_hub()

    def _process_loop(self):
        logger.info("Worker loop started")

        while self.running:
            try:
                now = time.time()
                self._ensure_hub_connection(now)
                
                with self.stream_lock:
                    active_sources = list(self.camera_sources)
                    active_streams = list(self.streams.items())
                    
                if not active_streams:
                    time.sleep(0.5)
                    continue

                for camera_id, stream in active_streams:
                    source_dict = next((s for s in active_sources if s["id"] == camera_id), None)
                    if not getattr(stream, "is_running", False):
                        if now - self.last_stream_retry >= self.stream_retry_interval:
                            self.last_stream_retry = now
                            if stream.start():
                                logger.info(f"Camera stream reconnected: {camera_id}")
                                
                    latest_frame, _ = stream.get_latest_frame()
                    if latest_frame is None:
                        if now - self.last_status_emit >= self.status_emit_interval:
                            self._emit_worker_status(False, camera_id=camera_id, source_dict=source_dict)
                        continue

                    # --- INDENTED: Process each camera's latest frame ---
                    frame = latest_frame
                    assert frame is not None
                    processed = frame.copy()
                    metrics = {
                        "people": 0,
                        "faces": [],
                        "ocrText": "",
                        "scene": "",
                        "cameraConnected": True,
                        "health": "online",
                    }

                    if now - self.last_status_emit >= self.status_emit_interval:
                        self._emit_worker_status(True, camera_id=camera_id, source_dict=source_dict)
                        # self.last_status_emit = now # Move this out or handle per camera?
                        # Let's keep status emit logic simple: once per camera interval

                    with self.modes_lock:
                        current_modes = dict(self.modes)

                    ai_required = self._modes_require_ai(current_modes)
                    if ai_required and self.ai is None:
                        self._request_ai_initialization()

                    # --- Human Detection (Throttled & Safe) ---
                    if current_modes.get("aiActive", True) and self.ai is not None:
                        people_count: int = 0
                        if current_modes.get("humanCount", True):
                            now_detect = time.time()
                            if now_detect - self.last_detection_time >= DETECTION_THROTTLE_SECONDS:
                                try:
                                    ai_sys: Any = self.ai
                                    res_frame, res_count = ai_sys.detect_humans(processed)
                                    processed = res_frame
                                    people_count = int(res_count)
                                    metrics["people"] = people_count
                                    self.last_detection_time = now_detect
                                except Exception as e:
                                    logger.error(f"Detection error: {e}")

                            if people_count > 0 and self._should_emit("human_detection", 3):
                                human_image_ref = self._save_evidence_frame(processed, "human")
                                self.emit_event(
                                    event_type="human_detection",
                                    severity="warning",
                                    message=f"Human presence detected: {people_count}",
                                    data={"count": int(people_count)},
                                    image_ref=human_image_ref, camera_id=camera_id,
                                )
                                self._notify(
                                    "Human Detected",
                                    f"Detected {int(people_count)} person(s) in camera view.",
                                    voice_message=f"Alert. {int(people_count)} person detected"
                                )

                        if current_modes.get("faceRec", False):
                            try:
                                # Now takes the frame directly and returns (annotated_frame, names)
                                ai_sys: Any = self.ai
                                processed, faces_res = ai_sys.recognize_faces(processed)
                                faces: List[str] = faces_res if isinstance(faces_res, list) else []
                                metrics["faces"] = faces
                                if faces and self._should_emit("intruder", 4):
                                    unknown_count = len([f for f in faces if f == "Unknown"])
                                    if unknown_count > 0:
                                        face_image_ref = self._save_evidence_frame(processed, "intruder")
                                        self.emit_event(
                                            event_type="intruder",
                                            severity="critical",
                                            message="Unknown face detected",
                                            data={"faces": faces, "unknownCount": unknown_count},
                                            image_ref=face_image_ref, camera_id=camera_id,
                                        )
                                        self._notify(
                                            "INTRUDER ALERT",
                                            f"Unknown face detected. Count: {unknown_count}",
                                            voice_message=f"Intruder alert. {unknown_count} unknown person detected"
                                        )
                                    else:
                                        known_names = [f for f in faces if f != "Unknown"]
                                        face_image_ref = self._save_evidence_frame(processed, "face")
                                        self.emit_event(
                                            event_type="face_recognition",
                                            severity="info",
                                            message="Known face recognized",
                                            data={"faces": faces},
                                            image_ref=face_image_ref, camera_id=camera_id,
                                        )
                                        safe_faces = [x for i, x in enumerate(faces) if i < 3] if isinstance(faces, list) else faces
                                        safe_known = [x for i, x in enumerate(known_names) if i < 2] if isinstance(known_names, list) else known_names
                                        self._notify(
                                            "Face Recognized",
                                            f"Known identity detected: {', '.join(safe_faces)}",
                                            voice_message=f"Known person recognized. {', '.join(safe_known)}"
                                        )
                            except Exception as e:
                                logger.error(f"Face Rec error: {e}")

                        if current_modes.get("ocr", False):
                            try:
                                # Now takes the frame directly and returns (annotated_frame, text)
                                ai_sys: Any = self.ai
                                processed, text_res = ai_sys.extract_text(processed)
                                text: str = str(text_res)
                                text = self._sanitize_ocr_text(text)
                                metrics["ocrText"] = text
                                if text and self._should_emit("ocr", 6):
                                    ocr_image_ref = self._save_evidence_frame(processed, "ocr")
                                    text_str = str(text)
                                    safe_text_240 = "".join([c for i, c in enumerate(text_str) if i < 240])
                                    safe_text_100 = "".join([c for i, c in enumerate(text_str) if i < 100])
                                    safe_text_120 = "".join([c for i, c in enumerate(text_str) if i < 120])
                                    self.emit_event(
                                        event_type="ocr",
                                        severity="info",
                                        message="OCR content extracted",
                                        data={"text": safe_text_240},
                                        image_ref=ocr_image_ref, camera_id=camera_id,
                                    )
                                    ocr_voice = f"Text extracted. {safe_text_100}" if len(text) > 0 else "Text extracted from image"
                                    self._notify(
                                        "OCR Extracted",
                                        f"Text extracted: {safe_text_120}",
                                        voice_message=ocr_voice
                                    )
                            except Exception as e:
                                logger.error(f"OCR error: {e}")

                        if current_modes.get("describeScene", False) and self._should_emit("scene_description", 10):
                            tmp_path = self._save_temp_frame(processed, ".jpg")
                            try:
                                ai_sys: Any = self.ai
                                caption_res = ai_sys.describe_scene(tmp_path)
                                caption: str = str(caption_res) if caption_res else ""
                                metrics["scene"] = caption
                                if caption:
                                    scene_image_ref = self._save_evidence_frame(processed, "scene")
                                    caption_str = str(caption)
                                    caption_240 = "".join([c for i, c in enumerate(caption_str) if i < 240])
                                    caption_140 = "".join([c for i, c in enumerate(caption_str) if i < 140])
                                    caption_120 = "".join([c for i, c in enumerate(caption_str) if i < 120])
                                    self.emit_event(
                                        event_type="scene_description",
                                        severity="info",
                                        message="Scene description generated",
                                        data={
                                            "caption": caption_240,
                                            "sceneDescription": caption,
                                            "sourceModel": "groq",
                                            "capturedAt": datetime.utcnow().isoformat() + "Z",
                                        },
                                        image_ref=scene_image_ref, camera_id=camera_id,
                                    )
                                    self._notify(
                                        "Scene Analysis",
                                        f"Scene description: {caption_140}",
                                        voice_message=f"Scene analysis. {caption_120}"
                                    )
                            finally:
                                if os.path.exists(tmp_path):
                                    os.remove(tmp_path)

                    encoded = self._encode_frame(processed)
                    if encoded and self.sio.connected:
                        try:
                            self.sio.emit(
                                "worker:frame",
                                {
                                    "cameraId": camera_id,
                                    "frame": encoded,
                                    "metrics": metrics,
                                    "timestamp": datetime.utcnow().isoformat() + "Z",
                                },
                            )
                        except Exception as e:
                            logger.warning(f"Event emit failed: {e}")

                # End of camera for-loop
                if now - self.last_status_emit >= self.status_emit_interval:
                    self.last_status_emit = now

                time.sleep(0.04)

            except Exception as exc:
                logger.exception("Worker pipeline error: %s", exc)
                self.emit_event(
                    event_type="system",
                    severity="warning",
                    message="Worker pipeline encountered an exception",
                    data={"error": str(exc)},
                )
                time.sleep(1)

        logger.info("Worker loop stopped")

    def start(self):
        self.stop_event.clear()
        
        with self.stream_lock:
            for src in self.camera_sources:
                cid = src.get("id")
                if cid and cid not in self.streams:
                    stream = self._build_stream(src)
                    self.streams[cid] = stream
                    if not stream.start():
                        logger.warning(f"Camera stream {cid} did not initialize immediately")

        self.running = True
        thread = threading.Thread(target=self._process_loop, daemon=False)
        self.worker_thread = thread
        thread.start()

        self._connect_to_hub()

        logger.info("AI worker started")

    def stop(self):
        self.running = False
        self.stop_event.set()

        thread = self.worker_thread
        self.worker_thread = None
        if thread is not None:
            thread.join(timeout=5.0)

        with self.stream_lock:
            for cid, stream in self.streams.items():
                try:
                    stream.stop()
                except:
                    pass
            self.streams.clear()

        if self.sio.connected:
            self.sio.disconnect()

        logger.info("AI worker stopped")


if __name__ == "__main__":
    worker = AIWorker()

    try:
        worker.start()
        logger.info("Worker main loop running")
        while not worker.stop_event.wait(1):
            pass
    except KeyboardInterrupt:
        logger.info("Interrupt received, shutting down worker")
    except SystemExit as exc:
        logger.exception("Worker received SystemExit: %s", exc)
    except Exception as exc:
        logger.exception("Worker startup failed: %s", exc)
    finally:
        logger.info("Worker shutdown requested")
        worker.stop()
