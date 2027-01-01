# Transform Anything

**Multimodal Spatial Computing OS** — control 3D digital environments, write in the air, and manipulate simulated robotics using your **eyes**, **hands**, and **voice**.

## Core Modules

- **`src/perception/`** — Local webcam capture and MediaPipe Tasks Vision (`FaceLandmarker` 478-point iris tracking + `HandLandmarker` 2-hand 21-point tracking).
- **`src/gaze/` (GazeOS)** — Eye-region geometry extraction, 9-point ridge-regression calibration, adaptive smoothing, dwell clicking, and Eye Aspect Ratio (EAR) blink confirmation.
- **`src/gestures/` (GestureOS)** — Real-time hand gesture recognition (`pinch`, `open_palm`, `point`, `fist`, `two_hand_scale`), wrist roll estimation, hysteresis, and configurable debouncing.
- **`src/voice/` & `src/intelligence/` (IntentOS)** — Google Gemini structured function calling (`/api/intent`) and Gemini Live real-time audio WebSocket (`/ws/live`), strictly validated with Zod schemas across 14 permitted actions (zero arbitrary code execution).
- **`src/interaction/`** — Unified event-driven Multimodal Interaction Engine (`gaze`, `gesture`, and `fusion` modes) with contextual pronoun resolution and destructive action confirmations.
- **`src/spatial/` (SpatialOS)** — Interactive Three.js 3D workspace (primitives, gaze raycasting, hand manipulation, undo/redo, hierarchy) + real-time **Air Writing** canvas with local shape/digit recognition (e.g., `Circle -> Sphere`, `Square -> Cube`, `"45"`).
- **`src/robotics/` & `src/simulation/` (RoboOS)** — 5-DOF articulated robotic arm with analytical inverse kinematics, tabletop physics & grasping, autonomous pick-and-place planning, Emergency Stop, human-to-robot coordinate transformation, and Demonstration-to-Robot trajectory recording/replay/JSONL export.
- **`backend/`** — Python FastAPI server keeping `GEMINI_API_KEY` strictly server-side, hosting `/api/intent`, `/ws/live`, `/api/health`, and `/api/trajectories`.

---

## Setup & Execution

### 1. Environment Variables

Copy `.env.example` to `.env` and add your Google Gemini API key:

```bash
cp .env.example .env
# Edit .env and set GEMINI_API_KEY=your_key_here
```

> **Security:** `GEMINI_API_KEY` is read exclusively by the Python FastAPI backend and is never exposed to frontend bundles. If no key is set yet, the app remains functional with a clearly labeled local deterministic command parser.

### 2. Frontend (React + Vite + TypeScript + Three.js + MediaPipe)

```bash
npm install
npm run dev
```

Frontend runs at `http://localhost:5173`.

### 3. Backend (FastAPI + Google Gemini / Gemini Live)

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### 4. Run Tests & Production Build

```bash
npm test
npm run build
```

---

## 6-Scene Demonstration Flow

1. **Eyes (GazeOS):** Click **Initialize Webcam & Vision** on Home, open **GazeOS**, run the **9-Point Calibration**, then look at tiles or 3D objects to dwell-select them.
2. **Hands (GestureOS + SpatialOS):** Open **Spatial Workspace**, pinch to grab an object, move your hand to translate, rotate your wrist to spin, or use two hands to expand/contract scale.
3. **Air Writing:** Toggle **Air Writing**, extend your index finger to write `45` or draw a square/circle/triangle in the air.
4. **Gemini (IntentOS):** Say or type `"Transform this drawing into a 3D object"` to convert your recognized air drawing into 3D geometry.
5. **Robotics (RoboOS):** Say `"Make the robot pick up the cube"` or switch to **Robotics Lab** to teleoperate the 5-DOF arm with your hand and record/replay trajectories.
6. **Multimodal Fusion:** In **Fusion Mode**, look at an object, pinch it, and say `"Move this one beside the robot"` — the engine fuses gaze target, gesture state, and voice intent.

## Notes & Current Scope

- Browser-native Three.js physics is used for RoboOS tabletop rigid-body simulation (gravity, table surface collision, grasp attachment) so the entire robotics lab runs smoothly on ordinary laptops without requiring native MuJoCo binary installation.
- MediaPipe WASM and `.task` model weights load from Google's CDN on first webcam initialization.

