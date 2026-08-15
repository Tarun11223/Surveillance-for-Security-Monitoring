"""
AI modules for surveillance system.
YOLO detection + Face recognition + OCR + Scene description
"""

import cv2  # type: ignore
import os
import base64
import mimetypes
import easyocr  # type: ignore
import pyttsx3  # type: ignore
import logging
import threading
import requests  # type: ignore
import torch  # type: ignore
import numpy as np  # type: ignore
from ultralytics import YOLO  # type: ignore

# Fix for PyTorch 2.6 weights_only=True default
# We monkeypatch torch.load to always use weights_only=False for local trusted YOLO models
_original_load = torch.load
def _patched_load(*args, **kwargs):
    if 'weights_only' not in kwargs:
        kwargs['weights_only'] = False
    return _original_load(*args, **kwargs)
torch.load = _patched_load

from datetime import datetime

# Stability fixes for Windows: Prevent OpenMP and COM thread conflicts
os.environ["KMP_DUPLICATE_LIB_OK"] = "TRUE"
os.environ["OMP_NUM_THREADS"] = "1" 

from config import GROQ_API_KEY, GROQ_VISION_MODEL  # type: ignore

# -------------------------------
# Logger
# -------------------------------

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# -------------------------------
# Optional imports
# -------------------------------

try:
    import face_recognition  # type: ignore
    FACE_AVAILABLE = True
except:
    FACE_AVAILABLE = False
    logger.warning("face_recognition not installed")

try:
    from pushbullet import Pushbullet  # type: ignore
    PUSH_AVAILABLE = True
except:
    PUSH_AVAILABLE = False
    logger.warning("Pushbullet not installed")

# -------------------------------
# EasyOCR reader (lazy init)
# -------------------------------

_ocr_reader = None

def _get_ocr_reader():
    global _ocr_reader
    if _ocr_reader is None:
        logger.info("Initializing EasyOCR reader (first use)...")
        _ocr_reader = easyocr.Reader(["en"], gpu=False, verbose=False)
        logger.info("EasyOCR reader ready")
    return _ocr_reader

# -------------------------------
# Text to Speech
# -------------------------------

import queue
from typing import Any

class VoiceAlert:
    _q: queue.Queue = queue.Queue()
    _thread: Any = None

    @staticmethod
    def _worker():
        try:
            if os.name == 'nt':
                import pythoncom  # type: ignore
                pythoncom.CoInitialize()
        except:
            pass

        engine = None
        try:
            engine = pyttsx3.init()
        except Exception as e:
            logger.warning(f"Voice engine init error: {e}")
            return

        while True:
            item = VoiceAlert._q.get()
            if item is None:
                break
            text, rate = item
            try:
                # Sanitize text for TTS (remove weird unicode/emoji that crash SAPI5)
                import re
                safe_text = re.sub(r'[^\x00-\x7F]+', '', text)
                if not safe_text.strip():
                    safe_text = "Content detected"
                    
                engine.setProperty('rate', rate)
                engine.say(safe_text)
                engine.runAndWait()
            except Exception as e:
                logger.warning(f"Voice engine speak error: {e}")

    @staticmethod
    def speak(text, rate=150):
        """Play voice alert in a non-blocking background thread with safe lock"""
        try:
            if VoiceAlert._thread is None or not VoiceAlert._thread.is_alive():
                VoiceAlert._thread = threading.Thread(target=VoiceAlert._worker, daemon=True)
                VoiceAlert._thread.start()
                
            VoiceAlert._q.put((text, rate))
            logger.info(f"🔊 Queued Voice: {text}")
        except Exception as e:
            logger.warning(f"Voice queuing error: {e}")

# -------------------------------
# Notification manager
# -------------------------------

class NotificationManager:

    def __init__(self, api_key=None, enable_voice=True, enable_pushbullet=True):

        self.pb_enabled = False
        self.voice_enabled = enable_voice
        self.pb = None

        # Initialize Pushbullet
        if api_key and PUSH_AVAILABLE and enable_pushbullet:
            try:
                self.pb = Pushbullet(api_key)
                self.pb_enabled = True
                logger.info("✅ Pushbullet connected")
            except Exception as e:
                logger.warning(f"⚠️  Pushbullet connection failed: {e}")

    def alert(self, title, message, voice_message=None):
        """Send complete alert: voice + Pushbullet"""
        
        # Voice alert
        if self.voice_enabled:
            voice_text = voice_message or message
            VoiceAlert.speak(voice_text)
        
        # Pushbullet notification
        pb = self.pb
        if self.pb_enabled and pb is not None:
            try:
                pb.push_note(title, message)
                logger.info(f"📱 Pushbullet: {title}")
            except Exception as e:
                logger.warning(f"❌ Pushbullet error: {e}")
    
    def send(self, title, msg):
        """Legacy method - sends both"""
        self.alert(title, msg)


# -------------------------------
# AI MODULES
# -------------------------------

class AIModules:

    def __init__(self,
                 yolo_model="yolov8m.pt",
                 faces_dir="known_faces",
                 push_key=None,
                 face_tolerance=0.45,
                 yolo_conf=0.45,
                 groq_key=None,
                 groq_model=None):

        self.yolo_model = None
        self.yolo_conf = yolo_conf
        self.groq_api_key = groq_key or os.getenv("GROQ_API_KEY", "") or GROQ_API_KEY
        self.groq_model = (
            groq_model
            or os.getenv("GROQ_VISION_MODEL", "")
            or GROQ_VISION_MODEL
            or "meta-llama/llama-4-scout-17b-16e-instruct"
        )
        self.groq_api_url = os.getenv("GROQ_VISION_API_URL", "https://api.groq.com/openai/v1/chat/completions")

        # Human detection using YOLOv8 (High accuracy)
        self.yolo_model_path = yolo_model if yolo_model else "yolov8n.pt"
        self.yolo = None # Lazy load on first use or in load_yolo
        self.yolo_conf = yolo_conf
        
        self.faces_dir = faces_dir
        self.known_face_encodings = []
        self.known_face_names = []
        self.face_tolerance = face_tolerance

        # Initialize notification manager with BOTH voice and Pushbullet enabled
        self.notifications = NotificationManager(api_key=push_key, enable_voice=True, enable_pushbullet=True)

        logger.info("✅ Initializing AI system with Voice & Pushbullet alerts enabled")

        self.load_yolo(yolo_model)
        self.load_faces()

    # -------------------------------
    # YOLO
    # -------------------------------

    def load_yolo(self, path):
        """Initialize YOLOv8 Nano for high-accuracy human detection"""
        try:
            logger.info(f"Loading YOLO model: {path}...")
            # Explicitly force CPU to avoid CUDA DLL conflicts on Windows
            yolo_model = YOLO(path)
            self.yolo = yolo_model
            yolo_model.to('cpu')
            logger.info("✅ YOLOv8 Person Detector active (CPU)")
        except Exception as e:
            logger.error(f"❌ YOLO load failed: {e}.")
            self.yolo = None

    # -------------------------------
    # FACE RECOGNITION
    # -------------------------------

    def load_faces(self):

        if not FACE_AVAILABLE:
            logger.warning("Face recognition disabled")
            return

        if not os.path.exists(self.faces_dir):
            logger.warning("Known faces folder missing")
            return

        for file in os.listdir(self.faces_dir):

            if file.lower().endswith((".jpg",".png",".jpeg")):

                path = os.path.join(self.faces_dir,file)

                try:

                    img = face_recognition.load_image_file(path)
                    enc = face_recognition.face_encodings(img)

                    if enc:

                        self.known_face_encodings.append(enc[0])
                        self.known_face_names.append(os.path.splitext(file)[0])

                        logger.info(f"Loaded face: {file}")

                except Exception as e:

                    logger.warning(f"Face load error {file}: {e}")

        logger.info(f"Total faces loaded: {len(self.known_face_names)}")

    def recognize_faces(self, frame):
        """
        Identify faces and draw bounding boxes with labels directly on the frame.
        Returns (annotated_frame, list_of_names)
        """
        if not FACE_AVAILABLE:
            return frame, []

        try:
            # Face recognition works better on small RGB images
            rgb_small = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            
            locs = face_recognition.face_locations(rgb_small)
            encs = face_recognition.face_encodings(rgb_small, locs)

            names = []
            for (top, right, bottom, left), enc in zip(locs, encs):
                if len(self.known_face_encodings) == 0:
                    name = "Unknown"
                else:
                    dist = face_recognition.face_distance(self.known_face_encodings, enc)
                    idx = dist.argmin()
                    name = self.known_face_names[idx] if dist[idx] < self.face_tolerance else "Unknown"

                names.append(name)
                
                # Draw "Tactical" Cyan Box
                color = (255, 255, 0) if name != "Unknown" else (0, 0, 255) # Cyan for known, Red for unknown
                cv2.rectangle(frame, (left, top), (right, bottom), color, 2)
                
                # Label with background for readability
                label = f"ID: {name}"
                cv2.rectangle(frame, (left, top - 25), (right, top), color, cv2.FILLED)
                cv2.putText(frame, label, (left + 6, top - 6), 
                            cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 0, 0), 2)

            return frame, names
        except Exception as e:
            logger.error(f"Face recognition failure: {e}")
            return frame, []

    # -------------------------------
    # HUMAN DETECTION
    # -------------------------------

    def detect_humans(self, frame):
        """
        Improved performance: human detection using YOLOv8.
        """
        try:
            # Use YOLO if available
            yolo_model = self.yolo
            if yolo_model is not None:
                # Workaround for YOLO 8.0.6 numpy array string coercion bug
                import tempfile
                tmp_path = os.path.join(tempfile.gettempdir(), "_yolo_human_detect.jpg")
                cv2.imwrite(tmp_path, frame)
                results = yolo_model.predict(source=tmp_path, conf=self.yolo_conf, verbose=False)
                
                count = 0
                for result in results:
                    boxes = result.boxes
                    for box in boxes:
                        # Only count class 0 (Person in COCO)
                        if int(box.cls[0].item()) != 0:
                            continue
                            
                        # Get coordinates safely
                        x1, y1, x2, y2 = [int(v.item()) for v in box.xyxy[0]]
                        
                        count += 1
                        # Draw Tactical Lime Green boxes for Humans
                        cv2.rectangle(frame, (x1, y1), (x2, y2), (0, 255, 0), 2)
                        
                        label = f"HUMAN {box.conf[0]:.2f}"
                        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.45, 1)
                        cv2.rectangle(frame, (x1, y1 - th - 10), (x1 + tw + 10, y1), (0, 255, 0), -1)
                        cv2.putText(frame, label, (x1 + 5, y1 - 5),
                                    cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 0, 0), 1, cv2.LINE_AA)
                
                return frame, count

            return frame, 0
        except Exception as e:
            logger.error(f"Human Detection error: {e}")
            return frame, 0

    # -------------------------------
    # OCR (IMPROVED WITH OVERLAYS)
    # -------------------------------

    def extract_text(self, frame):
        """
        Enhanced OCR text extraction using EasyOCR with visual region highlighting.
        Returns (annotated_frame, extracted_text)
        """
        try:
            # Run EasyOCR
            reader = _get_ocr_reader()
            
            # Use readtext with detailed=1 to get bounding boxes
            results = reader.readtext(frame, detail=1, paragraph=False)
            
            all_text_blocks = []
            for (bbox, text, prob) in results:
                if prob < 0.25: continue # Ignore low confidence
                
                all_text_blocks.append(text)
                
                # Draw bounding box for OCR region (Thin Cyan)
                pts = [tuple(map(int, p)) for p in bbox]
                cv2.polylines(frame, [np.array(pts)], True, (255, 255, 0), 1)
                
                # Small label
                top_left = pts[0]
                cv2.putText(frame, "TEXT", (top_left[0], top_left[1] - 5),
                            cv2.FONT_HERSHEY_SIMPLEX, 0.35, (255, 255, 0), 1)

            final_text = " ".join(all_text_blocks).strip()
            if final_text:
                preview = "".join([c for i, c in enumerate(final_text) if i < 50]) if len(final_text) > 50 else final_text
                logger.info(f"✅ OCR Extracted: {preview}...")

            return frame, final_text
        except Exception as e:
            logger.error(f"OCR extraction failed: {e}")
            return frame, ""

    # -------------------------------
    # GROQ SCENE DESCRIPTION
    # -------------------------------

    def _encode_image_as_data_url(self, image_path):
        mime_type, _ = mimetypes.guess_type(image_path)
        if not mime_type:
            mime_type = "image/jpeg"

        with open(image_path, "rb") as image_file:
            encoded = base64.b64encode(image_file.read()).decode("utf-8")

        return f"data:{mime_type};base64,{encoded}"

    def describe_scene(self, image_path):
        if not self.groq_api_key:
            logger.warning("GROQ_API_KEY not set; scene description disabled")
            return ""

        if not os.path.exists(image_path):
            logger.warning(f"Scene image missing: {image_path}")
            return ""

        try:
            image_data_url = self._encode_image_as_data_url(image_path)
            payload = {
                "model": self.groq_model,
                "temperature": 0.2,
                "max_completion_tokens": 180,
                "messages": [
                    {
                        "role": "system",
                        "content": (
                            "You describe surveillance camera frames. "
                            "Write a compact but information-dense factual scene description. "
                            "Mention visible people count, apparent gender only if visually clear, "
                            "clothing or colors, handheld objects, actions, visible text, camera framing, and setting. "
                            "Do not guess identities or hidden details."
                        ),
                    },
                    {
                        "role": "user",
                        "content": [
                            {
                                "type": "text",
                                "text": (
                                    "Describe this surveillance frame in 1 to 2 concise sentences. "
                                    "Include concrete searchable details that would help someone later find this frame."
                                ),
                            },
                            {
                                "type": "image_url",
                                "image_url": {
                                    "url": image_data_url,
                                },
                            },
                        ],
                    },
                ],
            }
            response = requests.post(
                self.groq_api_url,
                headers={
                    "Authorization": f"Bearer {self.groq_api_key}",
                    "Content-Type": "application/json",
                },
                json=payload,
                timeout=30,
            )
            response.raise_for_status()

            data = response.json()
            choices = data.get("choices", [])
            if not choices:
                logger.warning("Groq returned no choices for scene description")
                return ""

            message = choices[0].get("message", {})
            caption = message.get("content", "")
            if isinstance(caption, list):
                caption = " ".join(
                    item.get("text", "")
                    for item in caption
                    if isinstance(item, dict) and item.get("type") == "text"
                )

            caption = str(caption).strip()
            if caption:
                logger.info(f"Groq scene description generated with {self.groq_model}")
            return caption
        except requests.RequestException as e:
            logger.error(f"Groq request failed: {e}")
            return ""
        except Exception as e:
            logger.error(f"Scene description failed: {e}")
            return ""

# -------------------------------
# GLOBAL INSTANCE
# -------------------------------

_ai = None

def initialize_ai(
    yolo_path="yolov8m.pt",
    faces_dir="known_faces",
    pushbullet_key=None,
    face_tolerance=0.45,
    yolo_conf=0.45,
    groq_key=None,
    groq_model=None,
):

    global _ai

    _ai = AIModules(
        yolo_model=yolo_path,
        faces_dir=faces_dir,
        push_key=pushbullet_key,
        face_tolerance=face_tolerance,
        yolo_conf=yolo_conf,
        groq_key=groq_key,
        groq_model=groq_model,
    )

    return _ai

def get_ai():

    return _ai


# -------------------------------
# TEXT TO SPEECH
# -------------------------------

class TextToSpeech:

    @staticmethod
    def speak(text):

        engine = pyttsx3.init()

        engine.say(text)

        engine.runAndWait()
