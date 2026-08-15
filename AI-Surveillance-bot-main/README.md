# 🛡️ SurveillanceBot C2 Tactical Command Center

A professional, AI-powered surveillance platform featuring real-time multi-camera streaming, tactical geo-spatial tracking, and a cognitive intelligence engine.

---

## 🚀 Key Features

### 📡 Tactical Geo-Location (Google Maps SDK)
- **Live Target Lock-On**: The map automatically pans to any camera detecting an intruder or unknown face.
- **Persistent DB Calibration**: Drag-and-drop cameras on the map to set their physical coordinates. Positions are saved permanently to MongoDB.
- **Reverse Geocoding**: Automatically resolves GPS coordinates into physical street addresses for rapid incident reporting.

### 🧠 Advanced AI Pipeline (Python Worker)
- **YOLOv8 Human Detection**: Real-time person counting and high-accuracy intrusion monitoring.
- **Biometric Face Recognition**: Compares live feeds against a known personnel database; flags unauthorized visitors as "Intruders".
- **Optical Character Recognition (OCR)**: Detects and reads text (badges, license plates) directly from the video stream with live bounding boxes.
- **Semantic Scene Analysis**: An LLM-powered engine (Groq) that narrates the context of a scene (e.g., *"A person is standing near the restricted server rack"*).

### 🔍 Command & Control (C2) Hub
- **"Ask The Footage" (Semantic RAG Search)**: Query your history using natural language (e.g., *"Show me everyone wearing a red jacket yesterday"*). Powered by Vector Search.
- **Intelligence Status Monitor**: Real-time "Armed/Standby" control over AI payloads with live model health tracking.
- **Event Timeline**: A scrollable, real-time log of every detection with timestamped image snapshots saving directly to the local `evidence/` directory.

---

## 🛠️ Technology Stack

| Layer | Technology |
|---|---|
| **Frontend Dashboard** | React (Vite), Tailwind CSS, Socket.io-client, Google Maps SDK |
| **Backend API Hub** | Node.js, Express, Socket.io, Mongoose (MongoDB) |
| **Cognitive Engine** | Groq API (LLM), MongoDB Atlas Vector Search |
| **Vision Worker** | Python, OpenCV, YOLOv8 (Ultralytics), `face_recognition`, EasyOCR |

---

## 🏗️ System Architecture

```mermaid
graph TD
    subgraph "Edge / Field"
        Camera[Raspberry Pi / Webcam] -->|TCP/DSHOW| Worker[Python AI Worker]
    end

    subgraph "Intelligence Core"
        Worker -->|Socket.io| Backend[Node.js API Server]
        Backend -->|Persist| DB[(MongoDB Atlas)]
        Backend -->|Embedding| Search[Vector Search]
        Backend -->|Narrative| Groq[Groq AI]
    end

    subgraph "Control Surface"
        Backend -->|Real-time| UI[React C2 Dashboard]
        UI -->|Command| Backend
    end
```

---

## ⚙️ Installation & Setup

### 1. Database & Cognitive Setup
1. Initialize a **MongoDB Atlas Cluster**.
2. Configure a **Vector Search Index** on the `EventLog` collection for the `vectorEmbedding` field.
3. Obtain a **Groq API Key** for the Scene Narrative and Semantic Search capabilities.
4. Obtain a **Pushbullet API Key** for remote phone notifications.

### 2. Configure Environment Variables (`.env`)
You need to set up three environment files before running the system to keep your API keys secure:

- **Root `.env` (For Python Worker):**
  Create a file named `.env` in the root folder:
  ```env
  GROQ_API_KEY=your_groq_api_key_here
  PUSHBULLET_API_KEY=your_pushbullet_api_key_here
  ```

- **Backend `.env` (`backend/.env`):**
  ```env
  MONGO_URI=mongodb+srv://...
  GROQ_API_KEY=your_groq_api_key_here
  CORS_ORIGIN=http://localhost:5173
  PORT=4000
  ```

- **Frontend `.env` (`frontend/.env`):**
  ```env
  VITE_GOOGLE_MAPS_API_KEY=your_google_maps_key_here
  ```

### 3. Start the Backend Hub
```bash
cd backend
npm install
npm run dev
```

### 4. Start the Frontend Dashboard
```bash
cd frontend
npm install
npm run dev
```

### 5. Start the AI Vision Worker
```bash
# Ensure Python 3.9+ is installed
pip install -r requirements.txt
# Optional: pip install -r requirements-face.txt (for biometric face ID)

# Run the worker to connect to the backend
python ai_worker.py
```
> **Tip:** Add photos of authorized personnel to the `known_faces/` folder (e.g., `john_doe.jpg`) before starting the worker to enable biometric recognition!

---

## 🎮 Operational Commands (Keyboard Shortcuts)
- **`S`** - Arm/Start Surveillance
- **`X`** - Disarm/Stop System
- **`H`** - Toggle Human Detection Payload
- **`F`** - Toggle Face Biometrics
- **`T`** - Toggle OCR Text Extraction
- **`D`** - Trigger Manual Scene Description

---

## 📄 License
This platform is designed for tactical demonstration and project expo purposes. Built with visual excellence and agentic intelligence.
