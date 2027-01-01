import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
import json
import os
import re
import select
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any, Optional

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

ENV_PATH = Path(__file__).resolve().parent.parent / ".env"
load_dotenv(ENV_PATH, override=True)

try:
    from google import genai
    from google.genai import types as genai_types
    HAS_GENAI = True
except ImportError:
    genai = None
    genai_types = None
    HAS_GENAI = False

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
GEMINI_LIVE_MODEL = os.getenv("GEMINI_LIVE_MODEL", "gemini-2.5-flash-native-audio-preview-12-2025")

DATA_DIR = Path(__file__).resolve().parent / "data" / "trajectories"
DATA_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_INTENTS = {
    "create_object",
    "modify_object",
    "animate_object",
    "create_world",
    "modify_world",
    "delete_object",
    "select_object",
    "move_object",
    "rotate_object",
    "scale_object",
    "duplicate_object",
    "draw_shape",
    "create_robot",
    "move_robot",
    "grasp_object",
    "release_object",
    "switch_environment",
    "change_workspace",
}

PART_SHAPES = [
    "cube",
    "sphere",
    "cylinder",
    "cone",
    "plane",
    "prism",
    "pyramid",
    "torus",
    "octahedron",
    "dodecahedron",
    "capsule",
    "arch",
]

PART_ITEM_SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "name": {
            "type": "STRING",
            "description": "Semantic part name like 'roof', 'walls', 'window_front', 'nose_cone', 'fin_left', 'thruster_glow', 'trunk', 'canopy'",
        },
        "shape": {"type": "STRING", "enum": PART_SHAPES},
        "position": {
            "type": "OBJECT",
            "properties": {
                "x": {"type": "NUMBER"},
                "y": {"type": "NUMBER"},
                "z": {"type": "NUMBER"},
            },
            "required": ["x", "y", "z"],
        },
        "rotation": {
            "type": "OBJECT",
            "properties": {
                "x": {"type": "NUMBER"},
                "y": {"type": "NUMBER"},
                "z": {"type": "NUMBER"},
            },
        },
        "scale": {
            "type": "OBJECT",
            "properties": {
                "x": {"type": "NUMBER"},
                "y": {"type": "NUMBER"},
                "z": {"type": "NUMBER"},
            },
            "required": ["x", "y", "z"],
        },
        "color": {"type": "STRING", "description": "6-digit hex color"},
        "metalness": {"type": "NUMBER"},
        "roughness": {"type": "NUMBER"},
        "emissive": {"type": "STRING", "description": "Hex glow color"},
        "emissiveIntensity": {"type": "NUMBER"},
        "opacity": {"type": "NUMBER"},
    },
    "required": ["name", "shape", "position", "scale", "color"],
}

SYSTEM_INSTRUCTION = """You are IntentOS — an Agentic Blender 3D architect, animator, and world-building intelligence inside Transform Anything.
Your job is to translate natural-language voice commands into EXACTLY ONE validated structured tool call. Never output arbitrary code.

AGENTIC BLENDER RULES:
1. ADDING OBJECTS & ARCHITECTURE (`create_object` with `type="custom"` and `parts[]`):
   - Whenever the user says "add a building", "add a skyscraper", "build a futuristic rocket", "add a house", "add a tree", "create a car", ALWAYS call `create_object` (which adds to the existing scene without wiping it!) with `type="custom"` and 6 to 22 carefully proportioned, semantically named `parts[]`!
   - Example — "add a building": include `foundation`, `main_tower`, `window_strip_1..4` (emissive glowing glass), `roof_ledge`, `penthouse`, `antenna_spire` stacked cleanly from local `y=0` upward.
   - Grounding rule: local `y=0` is the base; stack parts upward along `+Y` so nothing floats awkwardly.
   - Semantic naming rule: name EVERY part (`roof`, `walls`, `window_front`, `nose_cone`, `fin_left`, `thruster_glow`, `trunk`, `canopy`) so follow-up voice edits work surgically.

2. ANIMATING OBJECTS (`animate_object`):
   - When the user says "make it fly", "launch it", "fly and land" -> call `animate_object` with `preset="fly_and_land"`, `durationSec=5.5`, `height=4.5`, `loop=false`.
   - "make it float" / "hover" -> `preset="hover"`, `loop=true`.
   - "make it spin" -> `preset="spin"`, `axis="y"`, `loop=true`.
   - "make it orbit" -> `preset="orbit"`, `radius=2.8`, `loop=true`.
   - "make it bounce" -> `preset="bounce"`, `height=2.2`, `loop=true`.
   - "stop animating" / "freeze" -> `preset="none"`.
   - For bespoke choreography ("jump up, do a 360 flip, then land over on the left"), use `preset="keyframes"` with an array of timed `keyframes` (`t`, `position`, `rotation`, `scale`).

3. PROGRAMMATIC SCENE & SKY (`modify_world` & `create_world`):
   - "add sky" / "add blue sky with clouds" -> call `modify_world` with `timeOfDay="day"`, `skyEnabled=true`, `cloudsEnabled=true`, `skyTopColor="#1d4ed8"`, `skyBottomColor="#bae6fd"`.
   - "turn it into night" / "add stars" -> call `modify_world` with `timeOfDay="night"`, `skyEnabled=true`, `stars=true`, `cloudsEnabled=false`, `skyTopColor="#020617"`, `skyBottomColor="#0f172a"`.
   - "make it sunset" -> call `modify_world` with `timeOfDay="sunset"`, `skyEnabled=true`, `cloudsEnabled=true`, `stars=true`, `skyTopColor="#1e1b4b"`, `skyBottomColor="#f97316"`.
   - "create a Japanese zen garden" / "create a futuristic city" -> call `create_world` with cohesive sky/lighting AND 5 to 12 spatially arranged multi-part structures.

4. CONVERSATIONAL EDITING (`modify_object`):
   - NEVER call `create_object` when editing an existing object!
   - Whole object recolor ("change cube color from green to blue") -> `modify_object` with `target` and `color`.
   - Part-level edit ("make the roof gold") -> `modify_object` with `part_target="roof"`, `color="#eab308"`, `metalness=0.9`, `roughness=0.18`.
   - Adding details ("add glowing windows") -> `modify_object` with `add_parts=[...]`.
"""

TOOL_DECLARATIONS = [
    {
        "name": "create_object",
        "description": "Write a 3D object into existence — either a single colored primitive OR a richly detailed multi-part custom 3D sculpture/architecture/vehicle.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "type": {"type": "STRING", "enum": PART_SHAPES + ["custom"]},
                "name": {"type": "STRING", "description": "Descriptive name like 'Red Cube' or 'Futuristic Rocket'"},
                "color": {"type": "STRING", "description": "Primary 6-digit hex color"},
                "scale": {"type": "NUMBER", "description": "Overall scale multiplier (default 1.0)"},
                "metalness": {"type": "NUMBER"},
                "roughness": {"type": "NUMBER"},
                "emissive": {"type": "STRING"},
                "emissiveIntensity": {"type": "NUMBER"},
                "opacity": {"type": "NUMBER"},
                "parts": {
                    "type": "ARRAY",
                    "description": "When type='custom', compose 6-22 named 3D parts stacked cleanly from local y=0 upward.",
                    "items": PART_ITEM_SCHEMA,
                },
            },
            "required": ["type", "name", "color"],
        },
    },
    {
        "name": "modify_object",
        "description": "Conversationally edit an EXISTING 3D object or specific named parts of it (recolor whole object, recolor a specific part like 'roof', add new parts like glowing windows, or remove a part).",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING", "description": "Object name, type, id, or 'selected'"},
                "part_target": {"type": "STRING", "description": "Optional part name substring to edit only matching parts (e.g. 'roof', 'window', 'nose_cone', 'fin')"},
                "color": {"type": "STRING", "description": "New 6-digit hex color"},
                "name": {"type": "STRING"},
                "type": {"type": "STRING", "enum": PART_SHAPES},
                "metalness": {"type": "NUMBER"},
                "roughness": {"type": "NUMBER"},
                "emissive": {"type": "STRING"},
                "emissiveIntensity": {"type": "NUMBER"},
                "opacity": {"type": "NUMBER"},
                "add_parts": {
                    "type": "ARRAY",
                    "description": "Append new named 3D parts onto the existing object (e.g. glowing windows, antenna, spire).",
                    "items": PART_ITEM_SCHEMA,
                },
                "remove_part": {"type": "STRING", "description": "Remove parts matching this name substring"},
            },
        },
    },
    {
        "name": "animate_object",
        "description": "Animate an existing 3D object with cinematic motion presets (fly_and_land, hover, spin, orbit, bounce, pulse) or custom timed keyframes.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING", "description": "Object name, type, id, or 'selected'"},
                "preset": {
                    "type": "STRING",
                    "enum": ["fly_and_land", "hover", "spin", "orbit", "bounce", "pulse", "keyframes", "none"],
                },
                "durationSec": {"type": "NUMBER", "description": "Duration of one cycle in seconds (e.g. 5.5 for fly_and_land)"},
                "height": {"type": "NUMBER", "description": "Peak flight/bounce height in meters"},
                "radius": {"type": "NUMBER", "description": "Orbit radius"},
                "speed": {"type": "NUMBER"},
                "axis": {"type": "STRING", "enum": ["x", "y", "z"]},
                "loop": {"type": "BOOLEAN"},
                "keyframes": {
                    "type": "ARRAY",
                    "description": "Custom animation keyframes when preset='keyframes'.",
                    "items": {
                        "type": "OBJECT",
                        "properties": {
                            "t": {"type": "NUMBER", "description": "Time in seconds"},
                            "position": {
                                "type": "OBJECT",
                                "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"}, "z": {"type": "NUMBER"}},
                            },
                            "rotation": {
                                "type": "OBJECT",
                                "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"}, "z": {"type": "NUMBER"}},
                            },
                            "scale": {
                                "type": "OBJECT",
                                "properties": {"x": {"type": "NUMBER"}, "y": {"type": "NUMBER"}, "z": {"type": "NUMBER"}},
                            },
                        },
                        "required": ["t"],
                    },
                },
            },
            "required": ["preset"],
        },
    },
    {
        "name": "create_world",
        "description": "Generate an entire 3D virtual world/environment with cohesive lighting, atmosphere, and 5-12 spatially arranged single or multi-part 3D structures.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "name": {"type": "STRING"},
                "timeOfDay": {"type": "STRING", "enum": ["void", "day", "sunset", "night", "cyberpunk"]},
                "backgroundColor": {"type": "STRING"},
                "fogColor": {"type": "STRING"},
                "fogDensity": {"type": "NUMBER"},
                "groundColor": {"type": "STRING"},
                "gridColor": {"type": "STRING"},
                "ambientIntensity": {"type": "NUMBER"},
                "sunColor": {"type": "STRING"},
                "sunIntensity": {"type": "NUMBER"},
                "stars": {"type": "BOOLEAN"},
                "skyEnabled": {"type": "BOOLEAN", "description": "Render a 3D gradient sky dome"},
                "skyTopColor": {"type": "STRING", "description": "Hex zenith sky color"},
                "skyBottomColor": {"type": "STRING", "description": "Hex horizon sky color"},
                "cloudsEnabled": {"type": "BOOLEAN", "description": "Render drifting 3D clouds in the sky"},
                "clear_existing": {"type": "BOOLEAN"},
                "objects": {
                    "type": "ARRAY",
                    "items": {
                        "type": "OBJECT",
                        "properties": {
                            "type": {"type": "STRING", "enum": PART_SHAPES + ["custom"]},
                            "name": {"type": "STRING"},
                            "color": {"type": "STRING"},
                            "position": {
                                "type": "OBJECT",
                                "properties": {
                                    "x": {"type": "NUMBER"},
                                    "y": {"type": "NUMBER"},
                                    "z": {"type": "NUMBER"},
                                },
                                "required": ["x", "y", "z"],
                            },
                            "rotation": {
                                "type": "OBJECT",
                                "properties": {
                                    "x": {"type": "NUMBER"},
                                    "y": {"type": "NUMBER"},
                                    "z": {"type": "NUMBER"},
                                },
                            },
                            "scale": {"type": "NUMBER"},
                            "metalness": {"type": "NUMBER"},
                            "roughness": {"type": "NUMBER"},
                            "emissive": {"type": "STRING"},
                            "emissiveIntensity": {"type": "NUMBER"},
                            "opacity": {"type": "NUMBER"},
                            "parts": {
                                "type": "ARRAY",
                                "items": PART_ITEM_SCHEMA,
                            },
                        },
                        "required": ["type", "name", "color", "position"],
                    },
                },
            },
            "required": ["name", "objects"],
        },
    },
    {
        "name": "modify_world",
        "description": "Change the current world's lighting, time of day, sky, fog, ground, or starfield (e.g. 'turn it into night', 'make it sunset', 'bright daylight').",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "timeOfDay": {"type": "STRING", "enum": ["void", "day", "sunset", "night", "cyberpunk"]},
                "name": {"type": "STRING"},
                "backgroundColor": {"type": "STRING"},
                "fogColor": {"type": "STRING"},
                "fogDensity": {"type": "NUMBER"},
                "groundColor": {"type": "STRING"},
                "gridColor": {"type": "STRING"},
                "ambientIntensity": {"type": "NUMBER"},
                "sunColor": {"type": "STRING"},
                "sunIntensity": {"type": "NUMBER"},
                "stars": {"type": "BOOLEAN"},
                "skyEnabled": {"type": "BOOLEAN", "description": "Render a 3D gradient sky dome"},
                "skyTopColor": {"type": "STRING", "description": "Hex zenith sky color"},
                "skyBottomColor": {"type": "STRING", "description": "Hex horizon sky color"},
                "cloudsEnabled": {"type": "BOOLEAN", "description": "Render drifting 3D clouds"},
            },
        },
    },
    {
        "name": "delete_object",
        "description": "Delete a 3D object from the workspace.",
        "parameters": {
            "type": "OBJECT",
            "properties": {"target": {"type": "STRING"}},
        },
    },
    {
        "name": "select_object",
        "description": "Select a 3D object by name, type, or id.",
        "parameters": {
            "type": "OBJECT",
            "properties": {"target": {"type": "STRING"}},
            "required": ["target"],
        },
    },
    {
        "name": "move_object",
        "description": "Move an object in 3D space or relative to the robot.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING"},
                "relation": {
                    "type": "STRING",
                    "enum": ["left", "right", "up", "down", "forward", "back", "beside_robot", "center"],
                },
            },
        },
    },
    {
        "name": "rotate_object",
        "description": "Rotate an object by degrees around an axis.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING"},
                "axis": {"type": "STRING", "enum": ["x", "y", "z"]},
                "degrees": {"type": "NUMBER"},
            },
            "required": ["degrees"],
        },
    },
    {
        "name": "scale_object",
        "description": "Scale an object by a multiplicative factor (e.g. 2.0 for twice as large).",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING"},
                "factor": {"type": "NUMBER"},
            },
            "required": ["factor"],
        },
    },
    {
        "name": "duplicate_object",
        "description": "Create one or more copies of an object.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "target": {"type": "STRING"},
                "count": {"type": "INTEGER"},
            },
        },
    },
    {
        "name": "draw_shape",
        "description": "Transform a recognized air drawing into a 3D object or draw a shape.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "shape": {"type": "STRING", "enum": ["cube", "sphere", "cylinder", "cone", "plane", "prism"]},
                "from_air_writing": {"type": "BOOLEAN"},
            },
        },
    },
    {
        "name": "create_robot",
        "description": "Open robotics lab and position the robotic arm.",
        "parameters": {
            "type": "OBJECT",
            "properties": {"side": {"type": "STRING", "enum": ["left", "right", "center"]}},
        },
    },
    {
        "name": "move_robot",
        "description": "Move the robotic arm end effector in a direction.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "direction": {"type": "STRING", "enum": ["left", "right", "up", "down", "forward", "back", "home"]},
            },
            "required": ["direction"],
        },
    },
    {
        "name": "grasp_object",
        "description": "Command the robotic arm to pick up and place a target object.",
        "parameters": {
            "type": "OBJECT",
            "properties": {"target": {"type": "STRING"}},
        },
    },
    {
        "name": "release_object",
        "description": "Command the robotic arm to release its currently held object.",
        "parameters": {"type": "OBJECT", "properties": {}},
    },
    {
        "name": "switch_environment",
        "description": "Switch the active application view.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "environment": {
                    "type": "STRING",
                    "enum": ["spatial", "gaze", "settings"],
                }
            },
            "required": ["environment"],
        },
    },
    {
        "name": "change_workspace",
        "description": "Change interaction mode, toggle air writing, or reset the workspace.",
        "parameters": {
            "type": "OBJECT",
            "properties": {
                "mode": {"type": "STRING", "enum": ["gaze", "gesture", "fusion"]},
                "air_writing": {"type": "BOOLEAN"},
                "reset": {"type": "BOOLEAN"},
            },
        },
    },
]

app = FastAPI(title="Transform Anything Backend", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class IntentRequest(BaseModel):
    transcript: str
    context: dict[str, Any] = {}


class TrajectoryUpload(BaseModel):
    id: str
    name: str
    durationMs: int
    frameCount: int
    frames: list[dict[str, Any]]


@app.get("/api/health")
def health() -> dict[str, Any]:
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    configured = bool(api_key and HAS_GENAI)
    return {
        "status": "ok",
        "gemini_configured": configured,
        "live_available": configured,
        "has_api_key": bool(api_key),
        "has_genai_sdk": HAS_GENAI,
        "model": GEMINI_MODEL,
        "live_model": GEMINI_LIVE_MODEL,
    }


@app.post("/api/intent")
async def interpret_intent(req: IntentRequest) -> dict[str, Any]:
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI:
        raise HTTPException(
            status_code=503,
            detail="google-genai SDK not found in this Python environment. Start the server with backend/.venv/bin/uvicorn main:app --reload --port 8000",
        )
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="GEMINI_API_KEY is empty in .env. Set GEMINI_API_KEY and retry.",
        )

    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)
    prompt = (
        f"User voice command: {req.transcript}\n"
        f"Current multimodal workspace context (JSON):\n{json.dumps(req.context)}"
    )

    try:
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=genai_types.GenerateContentConfig(
                system_instruction=SYSTEM_INSTRUCTION,
                temperature=0.1,
                tools=[{"function_declarations": TOOL_DECLARATIONS}],
                tool_config=genai_types.ToolConfig(
                    function_calling_config=genai_types.FunctionCallingConfig(mode="ANY")
                ),
            ),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini API error: {exc}") from exc

    function_calls = getattr(response, "function_calls", None) or []
    if not function_calls:
        raise HTTPException(status_code=422, detail="Gemini returned no executable tool call.")

    call = function_calls[0]
    name = call.name
    if name not in ALLOWED_INTENTS:
        raise HTTPException(status_code=400, detail=f"Disallowed tool call: {name}")

    args = dict(call.args or {})
    return {
        "intent": name,
        "arguments": args,
        "target_reference": args.get("target"),
        "confidence": 0.94,
        "explanation": f"Gemini {model_name} structured function call",
        "source": "gemini-api",
    }


def resolve_live_model(client: Any, configured_model: str) -> str:
    """Finds an active model supporting bidiGenerateContent on this API key."""
    try:
        bidi_models: list[str] = []
        for m in client.models.list():
            actions = getattr(m, "supported_actions", None) or []
            if any("bidigeneratecontent" in str(a).lower() for a in actions):
                name = str(getattr(m, "name", "")).replace("models/", "")
                if name:
                    bidi_models.append(name)
        if configured_model in bidi_models:
            return configured_model
        if bidi_models:
            # Prefer flash live / native-audio models
            for preferred in bidi_models:
                if "flash" in preferred.lower():
                    return preferred
            return bidi_models[0]
    except Exception:
        pass
    return configured_model


@app.websocket("/ws/live")
async def gemini_live_ws(websocket: WebSocket) -> None:
    await websocket.accept()
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI:
        await websocket.send_json({
            "type": "error",
            "error": "google-genai SDK not found. Run backend with backend/.venv/bin/uvicorn main:app --reload --port 8000",
        })
        await websocket.close()
        return
    if not api_key:
        await websocket.send_json({
            "type": "error",
            "error": "GEMINI_API_KEY is not set in .env. Set it and retry for Gemini Live audio.",
        })
        await websocket.close()
        return

    # Live API (BidiGenerateContent WebSocket) requires api_version="v1beta"
    client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
    configured_live = os.getenv("GEMINI_LIVE_MODEL", GEMINI_LIVE_MODEL).strip() or GEMINI_LIVE_MODEL
    live_model = resolve_live_model(client, configured_live)

    is_native_audio = "native-audio" in live_model.lower()
    config: dict[str, Any] = {
        "response_modalities": ["AUDIO"] if is_native_audio else ["TEXT"],
        "system_instruction": SYSTEM_INSTRUCTION,
        "tools": [{"function_declarations": TOOL_DECLARATIONS}],
    }
    if is_native_audio:
        config["input_audio_transcription"] = {}
        config["output_audio_transcription"] = {}

    try:
        async with client.aio.live.connect(model=live_model, config=config) as session:
            async def receive_from_browser() -> None:
                while True:
                    msg = await websocket.receive()
                    if "bytes" in msg and msg["bytes"]:
                        await session.send_realtime_input(
                            audio=genai_types.Blob(
                                data=msg["bytes"],
                                mime_type="audio/pcm;rate=16000",
                            )
                        )
                    elif "text" in msg and msg["text"]:
                        payload = json.loads(msg["text"])
                        if payload.get("type") == "context":
                            ctx_text = f"Updated workspace context: {json.dumps(payload.get('context', {}))}"
                            await session.send_client_content(
                                turns={"role": "user", "parts": [{"text": ctx_text}]},
                                turn_complete=False,
                            )

            async def send_to_browser() -> None:
                async for response in session.receive():
                    if getattr(response, "text", None):
                        await websocket.send_json({"type": "transcript", "transcript": response.text})
                    server_content = getattr(response, "server_content", None)
                    if server_content:
                        in_trans = getattr(server_content, "input_transcription", None)
                        if in_trans and getattr(in_trans, "text", None):
                            await websocket.send_json({"type": "transcript", "transcript": in_trans.text})
                        out_trans = getattr(server_content, "output_transcription", None)
                        if out_trans and getattr(out_trans, "text", None):
                            await websocket.send_json({"type": "transcript", "transcript": out_trans.text})
                    tool_call = getattr(response, "tool_call", None)
                    if tool_call and getattr(tool_call, "function_calls", None):
                        tool_responses = []
                        for fc in tool_call.function_calls:
                            if fc.name in ALLOWED_INTENTS:
                                args = dict(fc.args or {})
                                await websocket.send_json({
                                    "type": "action",
                                    "intent": fc.name,
                                    "arguments": args,
                                    "target_reference": args.get("target"),
                                    "explanation": f"Gemini Live ({live_model}) real-time function call",
                                })
                                tool_responses.append(
                                    genai_types.FunctionResponse(
                                        id=fc.id,
                                        name=fc.name,
                                        response={"status": "dispatched"},
                                    )
                                )
                        if tool_responses:
                            await session.send_tool_response(function_responses=tool_responses)

            await asyncio.gather(receive_from_browser(), send_to_browser())
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        try:
            await websocket.send_json({"type": "error", "error": f"Gemini Live ({live_model}) error: {exc}"})
        except Exception:
            pass


class PaperScanRequest(BaseModel):
    image_base64: str
    instruction: Optional[str] = None


def detect_os_driver() -> dict[str, Any]:
    session = os.getenv("XDG_SESSION_TYPE", "unknown")
    if shutil.which("ydotool"):
        return {
            "available": True,
            "driver": "ydotool",
            "sessionType": session,
        }
    if shutil.which("xdotool") and os.getenv("DISPLAY"):
        return {
            "available": True,
            "driver": "xdotool",
            "sessionType": session,
        }
    try:
        import pyautogui  # type: ignore  # noqa: F401
        return {
            "available": True,
            "driver": "pyautogui",
            "sessionType": session,
        }
    except Exception:
        pass
    hint = (
        "Install ydotool for real Wayland OS mouse control (e.g. `sudo dnf install ydotool` or `sudo apt install ydotool`, then run `sudo ydotoold &`). Virtual cursor works immediately without it."
        if session == "wayland"
        else "Install xdotool or pyautogui for real OS mouse control. Virtual cursor works immediately without it."
    )
    return {
        "available": False,
        "driver": "virtual-only",
        "sessionType": session,
        "installHint": hint,
    }


def dispatch_os_input(driver: str, ev: dict[str, Any]) -> None:
    """Executes real OS mouse/click/scroll/media/volume events via detected driver."""
    ev_type = ev.get("type")
    try:
        if driver == "ydotool":
            if ev_type == "move_rel":
                dx = int(max(-200, min(200, ev.get("dx", 0))))
                dy = int(max(-200, min(200, ev.get("dy", 0))))
                subprocess.run(["ydotool", "mousemove", "--", str(dx), str(dy)], check=False, timeout=0.4)
            elif ev_type == "move_abs":
                nx = float(max(0.0, min(1.0, ev.get("nx", 0.5))))
                ny = float(max(0.0, min(1.0, ev.get("ny", 0.5))))
                subprocess.run(
                    ["ydotool", "mousemove", "--absolute", "-x", str(int(nx * 1920)), "-y", str(int(ny * 1080))],
                    check=False,
                    timeout=0.4,
                )
            elif ev_type == "click":
                code = "0xC0" if ev.get("button") != "right" else "0xC1"
                subprocess.run(["ydotool", "click", code], check=False, timeout=0.4)
            elif ev_type == "scroll":
                dy = int(ev.get("dy", 0))
                subprocess.run(["ydotool", "mousemove", "--wheel", "--", "0", str(dy)], check=False, timeout=0.4)
        elif driver == "xdotool":
            if ev_type == "move_rel":
                dx = int(max(-200, min(200, ev.get("dx", 0))))
                dy = int(max(-200, min(200, ev.get("dy", 0))))
                subprocess.run(["xdotool", "mousemove_relative", "--", str(dx), str(dy)], check=False, timeout=0.4)
            elif ev_type == "click":
                btn = "1" if ev.get("button") != "right" else "3"
                subprocess.run(["xdotool", "click", btn], check=False, timeout=0.4)
            elif ev_type == "scroll":
                btn = "4" if int(ev.get("dy", 0)) > 0 else "5"
                subprocess.run(["xdotool", "click", btn], check=False, timeout=0.4)

        # System media / volume actions work via wpctl/pactl/playerctl even on Wayland!
        if ev_type == "button":
            action = str(ev.get("action", ""))
            if action == "play_pause" and shutil.which("playerctl"):
                subprocess.run(["playerctl", "play-pause"], check=False, timeout=0.4)
            elif action == "next_track" and shutil.which("playerctl"):
                subprocess.run(["playerctl", "next"], check=False, timeout=0.4)
            elif action == "prev_track" and shutil.which("playerctl"):
                subprocess.run(["playerctl", "previous"], check=False, timeout=0.4)
            elif action == "vol_up" and shutil.which("wpctl"):
                subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%+"], check=False, timeout=0.4)
            elif action == "vol_down" and shutil.which("wpctl"):
                subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "5%-"], check=False, timeout=0.4)
            elif action == "mute" and shutil.which("wpctl"):
                subprocess.run(["wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"], check=False, timeout=0.4)
        elif ev_type == "slider" and ev.get("action") == "volume_slider":
            val = max(0.0, min(1.0, float(ev.get("value", 0.5))))
            if shutil.which("wpctl"):
                subprocess.run(["wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{val:.2f}"], check=False, timeout=0.4)
    except Exception:
        pass


@app.get("/api/os-control/status")
def os_control_status() -> dict[str, Any]:
    return detect_os_driver()


@app.post("/api/scan-paper")
async def scan_paper(req: PaperScanRequest) -> dict[str, Any]:
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI:
        raise HTTPException(status_code=503, detail="google-genai SDK not installed in backend/.venv")
    if not api_key:
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY is empty in .env")

    raw_b64 = req.image_base64.split(",")[-1].strip()
    try:
        image_bytes = base64.b64decode(raw_b64)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid base64 image: {exc}") from exc

    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)

    paper_prompt = f"""Analyze this webcam image of a hand-drawn paper interface (or desk surface).
Detect every drawn interactive control — such as a drawn rectangle for a trackpad, drawn buttons (with labels like PLAY, VOL+, VOL-, COPY, PASTE, MUTE, UNDO, CLICK, NEXT, SPACE, or musical notes), sliders, or scroll bars.
User instruction (if any): {req.instruction or 'Turn every drawn box/control on the paper into a live computer control.'}

Return STRICT JSON with this exact schema:
{{
  "summary": "Brief 1-sentence description of the detected paper interface",
  "controls": [
    {{
      "id": "unique-slug",
      "kind": "trackpad" | "button" | "slider" | "scroll_pad",
      "label": "Human readable label read from paper (e.g. 'TRACKPAD', 'PLAY', 'VOL +')",
      "action": "mouse_trackpad" | "left_click" | "right_click" | "play_pause" | "vol_up" | "vol_down" | "mute" | "next_track" | "prev_track" | "copy" | "paste" | "undo" | "scroll_up" | "scroll_down" | "space" | "enter" | "escape" | "synth_note" | "volume_slider",
      "box_2d": [ymin, xmin, ymax, xmax]
    }}
  ]
}}

RULES:
- box_2d MUST be [ymin, xmin, ymax, xmax] integers scaled 0 to 1000 relative to the image.
- If a large blank rectangle or box labeled TRACKPAD / MOUSE / PAD is drawn, set kind="trackpad", action="mouse_trackpad".
- If no clear paper drawing is visible, detect the largest flat paper/notebook area as a single trackpad.
"""

    try:
        response = client.models.generate_content(
            model=model_name,
            contents=[
                genai_types.Part.from_bytes(data=image_bytes, mime_type="image/jpeg"),
                paper_prompt,
            ],
            config=genai_types.GenerateContentConfig(
                temperature=0.1,
                response_mime_type="application/json",
            ),
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini Vision error: {exc}") from exc

    raw_text = (getattr(response, "text", None) or "").strip()
    try:
        parsed = json.loads(raw_text)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini Vision returned non-JSON: {exc}") from exc

    controls: list[dict[str, Any]] = []
    for idx, item in enumerate(parsed.get("controls", [])):
        box = item.get("box_2d")
        if not isinstance(box, list) or len(box) != 4:
            continue
        ymin, xmin, ymax, xmax = [max(0.0, min(1000.0, float(v))) for v in box]
        if ymax <= ymin + 10 or xmax <= xmin + 10:
            continue
        controls.append({
            "id": str(item.get("id") or f"ctrl-{idx}"),
            "kind": item.get("kind", "button"),
            "label": str(item.get("label") or f"Control {idx + 1}"),
            "action": item.get("action", "left_click"),
            "bounds": {
                "x": round(xmin / 1000.0, 4),
                "y": round(ymin / 1000.0, 4),
                "width": round((xmax - xmin) / 1000.0, 4),
                "height": round((ymax - ymin) / 1000.0, 4),
            },
            "value": 0.5 if item.get("kind") == "slider" else None,
        })

    return {
        "controls": controls,
        "summary": str(parsed.get("summary") or f"Detected {len(controls)} paper control(s)"),
        "source": "gemini-vision",
        "scannedAt": int(time.time() * 1000),
    }


@app.websocket("/ws/os-control")
async def os_control_ws(websocket: WebSocket) -> None:
    await websocket.accept()
    status = detect_os_driver()
    driver = status["driver"]
    try:
        while True:
            text = await websocket.receive_text()
            ev = json.loads(text)
            await asyncio.to_thread(dispatch_os_input, driver, ev)
    except WebSocketDisconnect:
        pass
    except Exception:
        pass


_panda_env: Any = None
_skill_distiller: Any = None
_benchmark_runner: Any = None
# Dedicated single thread so MuJoCo's EGL OpenGL context stays bound to one OS thread (prevents EGL_BAD_ACCESS)
_mujoco_executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="mujoco-egl")
# Active desktop WebSocket viewers: (websocket, send_lock) for thread-safe push notifications
_desktop_ws_clients: dict[WebSocket, asyncio.Lock] = {}
# Active mobile phone camera controllers: room_id -> {connected, last_seen, latest_snapshot_b64}
_phone_rooms: dict[str, dict[str, Any]] = {}
# Built-in HTTPS tunnel state for local phone camera pairing
_tunnel_state: dict[str, Any] = {
    "proc": None,
    "url": None,
    "provider": None,
    "error": None,
}


def get_panda_env() -> Any:
    global _panda_env
    if _panda_env is None:
        from ghost_operator.panda_env import PandaGhostEnv
        _panda_env = PandaGhostEnv(width=960, height=540)
    return _panda_env


def get_skill_distiller() -> Any:
    global _skill_distiller
    if _skill_distiller is None:
        from ghost_operator.distiller import SkillDistiller
        _skill_distiller = SkillDistiller()
    return _skill_distiller


def get_benchmark_runner() -> Any:
    global _benchmark_runner
    if _benchmark_runner is None:
        from ghost_operator.benchmark import BenchmarkRunner
        _benchmark_runner = BenchmarkRunner()
    return _benchmark_runner


def _any_phone_connected() -> bool:
    now = time.time()
    return any(r.get("connected") and (now - float(r.get("last_seen", 0))) < 15.0 for r in _phone_rooms.values())


def _latest_phone_snapshot_b64() -> Optional[str]:
    best_ts = 0.0
    best_b64: Optional[str] = None
    for r in _phone_rooms.values():
        ts = float(r.get("snapshot_ts", 0))
        if r.get("latest_snapshot_b64") and ts > best_ts:
            best_ts = ts
            best_b64 = str(r["latest_snapshot_b64"])
    return best_b64


async def run_in_mujoco(fn: Any, *args: Any) -> Any:
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(_mujoco_executor, fn, *args)


class GhostVisionRequest(BaseModel):
    webcam_b64: Optional[str] = None
    instruction: Optional[str] = None


class GhostRecordStartRequest(BaseModel):
    instruction: str = "Human-to-Panda demonstration"


async def execute_autonomous_recovery(env: Any, websocket: WebSocket, ws_send_lock: asyncio.Lock) -> None:
    """Closed-loop autonomous recovery: waits for physics to settle, visually diagnoses via Gemini Vision, logs to Agentic Memory, and replans."""
    try:
        pending = env.pending_recovery
        if not pending:
            return
        env.pending_recovery = None
        env.recovery_in_progress = True
        env.status_text = "AUTO-RECOVERY: Settling physics & inspecting with Gemini Vision..."

        # Wait ~0.65s for slipped/knocked cube to come to rest on the workbench
        await asyncio.sleep(0.65)
        # Read latest cached frame from stream_loop (zero concurrent renderer contention!)
        robot_jpeg = env.latest_jpeg
        telemetry = env.latest_telemetry
        if robot_jpeg is None or telemetry is None:
            robot_jpeg, telemetry = await run_in_mujoco(env.step_and_render)

        goal = pending.get("goal") or {}
        target_obj = str(goal.get("target_object") or "red_cube")
        destination = goal.get("destination") or "target_bin"
        reason = str(pending.get("reason") or "Task verification failed")

        diagnosis = f"Detected {reason}. Re-locating {target_obj} at updated tabletop coordinates."
        lesson = f"Re-approach {target_obj} vertically after slip"
        skill = "pick_and_place"

        load_dotenv(ENV_PATH, override=True)
        api_key = os.getenv("GEMINI_API_KEY", "").strip()
        if HAS_GENAI and api_key:
            model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
            client = genai.Client(api_key=api_key)
            recovery_prompt = f"""AUTONOMOUS FAILURE RECOVERY — Modular Robotics (Franka Emika Panda).
Active task: {telemetry.get("taskId", "cube_sort")} ({telemetry.get("taskName", "Cube Sorting")})
Failure detected: {reason}
Agentic Memory: {json.dumps(env.memory.to_prompt_context())}
Live MuJoCo state: {json.dumps({"objects": telemetry["objects"], "binPos": telemetry["binPos"], "eePos": telemetry["eePos"]})}

Inspect the attached MuJoCo camera image. Diagnose what went wrong, formulate a concise lesson for memory, and output the recovery skill.
Return STRICT JSON:
{{
  "diagnosis": "1-sentence visual diagnosis of the workspace and why the attempt failed",
  "lesson": "Short reusable lesson for agentic memory (under 12 words)",
  "next_step": "Short description of recovery plan",
  "skill": "pick_and_place" | "fold_cloth" | "store_in_drawer" | "clear_and_pick" | "build_tower" | "home",
  "target_object": "{target_obj}",
  "destination": "{destination}"
}}
"""
            try:
                resp = await asyncio.to_thread(
                    lambda: client.models.generate_content(
                        model=model_name,
                        contents=[
                            genai_types.Part.from_bytes(data=robot_jpeg, mime_type="image/jpeg"),
                            recovery_prompt,
                        ],
                        config=genai_types.GenerateContentConfig(
                            temperature=0.1,
                            response_mime_type="application/json",
                        ),
                    )
                )
                parsed = json.loads((getattr(resp, "text", None) or "{}").strip())
                diagnosis = str(parsed.get("diagnosis") or diagnosis)
                lesson = str(parsed.get("lesson") or lesson)
                skill = str(parsed.get("skill") or "pick_and_place")
                target_obj = str(parsed.get("target_object") or target_obj)
                destination = str(parsed.get("destination") or destination)
            except Exception:
                pass

        next_step = f"Re-grasping {target_obj} → {destination}"
        env.memory.begin_recovery_attempt(diagnosis=diagnosis, next_step=next_step, lesson=lesson)
        status = env.queue_skill(skill, target_obj, None, destination, None, is_recovery=True)

        try:
            async with ws_send_lock:
                await websocket.send_json({
                    "type": "recovery_event",
                    "diagnosis": diagnosis,
                    "lesson": lesson,
                    "next_step": next_step,
                    "skill": skill,
                    "target_object": target_obj,
                    "status": status,
                })
        except Exception:
            pass
    finally:
        env.recovery_in_progress = False


@app.websocket("/ws/ghost")
async def ghost_panda_ws(websocket: WebSocket) -> None:
    await websocket.accept()
    try:
        env = await run_in_mujoco(get_panda_env)
    except Exception as exc:
        await websocket.send_json({"type": "error", "error": f"MuJoCo init failed: {exc}"})
        await websocket.close()
        return

    stop_event = asyncio.Event()
    ws_send_lock = asyncio.Lock()
    _desktop_ws_clients[websocket] = ws_send_lock

    async def recv_loop() -> None:
        try:
            while not stop_event.is_set():
                raw = await websocket.receive_text()
                msg = json.loads(raw)
                mtype = msg.get("type")
                if mtype == "mirror":
                    env.set_mirror_pose(
                        float(msg.get("hand_x", 0.5)),
                        float(msg.get("hand_y", 0.5)),
                        float(msg.get("hand_z", 0.0)),
                        float(msg.get("wrist_roll", 0.0)),
                        bool(msg.get("pinch_closed", False)),
                        float(msg["palm_scale"]) if msg.get("palm_scale") is not None else None,
                    )
                elif mtype == "mirror_toggle":
                    env.mirror_enabled = bool(msg.get("enabled", True))
                elif mtype == "auto_recovery_toggle":
                    env.auto_recovery_enabled = bool(msg.get("enabled", True))
                elif mtype == "set_max_retries":
                    val = max(1, min(10, int(msg.get("value", 3))))
                    env.max_recovery_attempts = val
                    if env.memory.active_goal:
                        env.memory.active_goal["max_attempts"] = val
                elif mtype == "camera":
                    cam = str(msg.get("camera", "front_cam"))
                    if cam in ("front_cam", "overhead_cam", "side_cam"):
                        env.camera_name = cam
                elif mtype == "switch_task":
                    task_id = str(msg.get("task_id", "cube_sort"))
                    await run_in_mujoco(env.switch_task, task_id)
                elif mtype == "skill":
                    env.queue_skill(
                        str(msg.get("skill", "home")),
                        str(msg.get("target_object", "red_cube")),
                        msg.get("custom_xyz"),
                        msg.get("destination"),
                        msg.get("direction"),
                        instruction=msg.get("instruction") or f"{msg.get('skill', 'pick_and_place')} {msg.get('target_object', 'red_cube')}",
                    )
                elif mtype == "sabotage":
                    env.inject_sabotage(str(msg.get("kind", "reset")))
        except WebSocketDisconnect:
            stop_event.set()
        except Exception:
            stop_event.set()

    async def stream_loop() -> None:
        try:
            while not stop_event.is_set():
                t0 = time.perf_counter()
                jpeg_bytes, telemetry = await run_in_mujoco(env.step_and_render)

                # Closed-loop autonomous recovery trigger (set flag synchronously to prevent double-firing)
                if env.pending_recovery and not env.recovery_in_progress and env.auto_recovery_enabled:
                    env.recovery_in_progress = True
                    asyncio.create_task(execute_autonomous_recovery(env, websocket, ws_send_lock))

                telemetry["phoneConnected"] = _any_phone_connected()
                # Low-latency binary streaming: send compact telemetry JSON + raw JPEG bytes (saves 33% base64 overhead)
                async with ws_send_lock:
                    await websocket.send_json({
                        "type": "telemetry",
                        "telemetry": telemetry,
                    })
                    await websocket.send_bytes(jpeg_bytes)
                elapsed = time.perf_counter() - t0
                await asyncio.sleep(max(0.01, 0.040 - elapsed))  # ~25 FPS
        except Exception:
            stop_event.set()

    try:
        await asyncio.gather(recv_loop(), stream_loop())
    finally:
        _desktop_ws_clients.pop(websocket, None)


@app.websocket("/ws/phone-controller/{room_id}")
async def phone_controller_ws(websocket: WebSocket, room_id: str) -> None:
    """
    Ultra-low-latency mobile phone camera controller:
    Phone runs MediaPipe Hand Landmarker locally on its high-res camera and streams
    only ~120-byte hand pose JSON packets directly into MuJoCo (no raw video streaming!).
    """
    await websocket.accept()
    env = await run_in_mujoco(get_panda_env)
    room = _phone_rooms.setdefault(room_id, {})
    room["connected"] = True
    room["last_seen"] = time.time()
    try:
        while True:
            raw = await websocket.receive_text()
            msg = json.loads(raw)
            room["last_seen"] = time.time()
            mtype = msg.get("type")
            if mtype == "mirror":
                env.set_mirror_pose(
                    float(msg.get("hand_x", 0.5)),
                    float(msg.get("hand_y", 0.5)),
                    float(msg.get("hand_z", 0.0)),
                    float(msg.get("wrist_roll", 0.0)),
                    bool(msg.get("pinch_closed", False)),
                    float(msg["palm_scale"]) if msg.get("palm_scale") is not None else None,
                )
            elif mtype == "snapshot" and msg.get("image_b64"):
                room["latest_snapshot_b64"] = str(msg["image_b64"])
                room["snapshot_ts"] = time.time()
            elif mtype == "ping":
                await websocket.send_json({"type": "pong", "taskId": env.task_id, "status": env.status_text})
    except WebSocketDisconnect:
        pass
    except Exception:
        pass
    finally:
        room["connected"] = False


class DistillRequest(BaseModel):
    episode_id: Optional[str] = None
    instruction: Optional[str] = None
    webcam_b64: Optional[str] = None


class GemmaRunRequest(BaseModel):
    skill_id: str


@app.get("/api/ghost/tunnel/status")
async def ghost_tunnel_status() -> dict[str, Any]:
    proc = _tunnel_state.get("proc")
    running = proc is not None and proc.poll() is None
    if not running:
        already_ngrok = await asyncio.to_thread(_query_ngrok_api)
        if already_ngrok:
            return {"running": True, "url": already_ngrok, "provider": "ngrok", "error": None}
        _tunnel_state["proc"] = None
        _tunnel_state["url"] = None
    return {
        "running": running,
        "url": _tunnel_state.get("url") if running else None,
        "provider": _tunnel_state.get("provider") if running else None,
        "error": _tunnel_state.get("error"),
    }


@app.post("/api/ghost/tunnel/stop")
async def ghost_tunnel_stop() -> dict[str, Any]:
    proc = _tunnel_state.get("proc")
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    _tunnel_state["proc"] = None
    _tunnel_state["url"] = None
    _tunnel_state["provider"] = None
    _tunnel_state["error"] = None
    return {"running": False}


def _query_ngrok_api() -> Optional[str]:
    """Reads the active HTTPS public_url from ngrok's local agent API (ports 4040/4041)."""
    import urllib.request
    for api_port in (4040, 4041):
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{api_port}/api/tunnels", timeout=0.8) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            for t in data.get("tunnels", []):
                url = str(t.get("public_url") or "")
                if url.startswith("https://"):
                    return url
        except Exception:
            continue
    return None


def _spawn_https_tunnel(target_port: int = 5173) -> dict[str, Any]:
    """Starts ngrok on target_port, grabs the live https:// URL from ngrok's API/log, and returns it for the QR code."""
    existing = _tunnel_state.get("proc")
    if existing is not None and existing.poll() is None and _tunnel_state.get("url"):
        return {
            "running": True,
            "url": _tunnel_state["url"],
            "provider": _tunnel_state["provider"],
            "error": None,
        }

    # 1. Reuse already-running ngrok immediately if present on port 4040/4041
    already_ngrok = _query_ngrok_api()
    if already_ngrok:
        _tunnel_state["url"] = already_ngrok
        _tunnel_state["provider"] = "ngrok"
        _tunnel_state["error"] = None
        return {"running": True, "url": already_ngrok, "provider": "ngrok", "error": None}

    last_err = "ngrok not found in PATH."

    # 2. Spawn ngrok directly to a log file (DEVNULL stdio so pipe buffers never stall ngrok)
    ngrok_bin = shutil.which("ngrok") or ("/usr/local/bin/ngrok" if os.path.exists("/usr/local/bin/ngrok") else None)
    if ngrok_bin:
        log_path = Path("/tmp/gemma_ngrok.log")
        try:
            log_path.unlink(missing_ok=True)
        except Exception:
            pass
        try:
            proc = subprocess.Popen(
                [ngrok_bin, "http", str(target_port), f"--log={log_path}", "--log-format=json"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                start_new_session=True,
            )
            deadline = time.time() + 10.0
            found_url: Optional[str] = None
            err_msg: Optional[str] = None

            while time.time() < deadline:
                found_url = _query_ngrok_api()
                if found_url:
                    break
                if log_path.exists():
                    try:
                        for line in log_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                            line = line.strip()
                            if not line.startswith("{"):
                                continue
                            obj = json.loads(line)
                            u = str(obj.get("url") or "")
                            if u.startswith("https://"):
                                found_url = u
                                break
                            if obj.get("lvl") in ("eror", "crit") and obj.get("err"):
                                err_msg = str(obj["err"])
                    except Exception:
                        pass
                if found_url:
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.2)

            if found_url:
                _tunnel_state["proc"] = proc
                _tunnel_state["url"] = found_url
                _tunnel_state["provider"] = "ngrok"
                _tunnel_state["error"] = None
                return {"running": True, "url": found_url, "provider": "ngrok", "error": None}
            try:
                proc.terminate()
            except Exception:
                pass
            last_err = f"ngrok error: {err_msg or 'could not open tunnel (check `ngrok config check`)'}"
        except Exception as exc:
            last_err = f"ngrok failed: {exc}"

    _tunnel_state["error"] = last_err
    return {"running": False, "url": None, "provider": None, "error": last_err}


@app.post("/api/ghost/tunnel/start")
async def ghost_tunnel_start(port: int = 5173) -> dict[str, Any]:
    return await asyncio.to_thread(_spawn_https_tunnel, port)


class BenchmarkStartRequest(BaseModel):
    num_trials: int = 5
    skill_id: Optional[str] = None


@app.get("/api/ghost/benchmark/status")
async def ghost_benchmark_status() -> dict[str, Any]:
    return get_benchmark_runner().status()


@app.get("/api/ghost/benchmark/export")
async def ghost_benchmark_export() -> PlainTextResponse:
    md = get_benchmark_runner().to_markdown()
    return PlainTextResponse(
        content=md,
        media_type="text/markdown",
        headers={"Content-Disposition": 'attachment; filename="modular_robotics_benchmark.md"'},
    )


@app.post("/api/ghost/benchmark/start")
async def ghost_benchmark_start(req: BenchmarkStartRequest) -> dict[str, Any]:
    """Starts the 3-condition paired ablation benchmark in a background thread (100% real MuJoCo + Gemma API)."""
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI or not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key or google-genai SDK not ready.")

    runner = get_benchmark_runner()
    if runner.running:
        return runner.status()

    distiller = get_skill_distiller()
    skill_card = distiller.get_skill(req.skill_id) if req.skill_id else None
    fallback_model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)

    async def _run_bg() -> None:
        await asyncio.to_thread(
            runner.run_sync,
            client,
            distiller,
            fallback_model,
            skill_card,
            req.num_trials,
        )

    asyncio.create_task(_run_bg())
    return {"running": True, "progress": {"completed": 0, "total": req.num_trials * 3, "stage": "Starting benchmark..."}}


@app.get("/api/ghost/skills")
async def ghost_list_skills() -> list[dict[str, Any]]:
    return get_skill_distiller().list_skills()


@app.delete("/api/ghost/skills/{skill_id}")
async def ghost_delete_skill(skill_id: str) -> dict[str, Any]:
    return {"deleted": get_skill_distiller().delete_skill(skill_id)}


@app.post("/api/ghost/distill")
async def ghost_distill_skill(req: DistillRequest) -> dict[str, Any]:
    """Teacher Step: Gemini distills a recorded demonstration (or live workspace) into a vision-free Skill Card."""
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI or not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key or google-genai SDK not ready.")

    env = await run_in_mujoco(get_panda_env)
    robot_jpeg = env.latest_jpeg
    telemetry = env.latest_telemetry
    if robot_jpeg is None or telemetry is None:
        robot_jpeg, telemetry = await run_in_mujoco(env.step_and_render)

    ep_summary = env.get_episode_keyframes(req.episode_id) if req.episode_id else None
    instruction = (
        (req.instruction or "").strip()
        or (ep_summary.get("instruction") if ep_summary else "")
        or (env.memory.active_goal["instruction"] if env.memory.active_goal else "")
        or f"Complete {telemetry.get('taskName', 'manipulation task')}"
    )

    human_jpeg: Optional[bytes] = None
    cam_b64 = req.webcam_b64 or _latest_phone_snapshot_b64()
    if cam_b64:
        try:
            human_jpeg = base64.b64decode(cam_b64.split(",")[-1].strip())
        except Exception:
            human_jpeg = None

    teacher_model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)
    try:
        card = await asyncio.to_thread(
            get_skill_distiller().distill_with_gemini,
            client,
            genai_types,
            teacher_model,
            env.task_id,
            instruction,
            telemetry,
            robot_jpeg,
            ep_summary,
            human_jpeg,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini Teacher distillation failed: {exc}") from exc

    return {"skill": card}


@app.post("/api/ghost/video-imitate")
async def ghost_video_imitate(
    request: Request,
    instruction: Optional[str] = None,
    auto_run_gemma: bool = False,
) -> dict[str, Any]:
    """
    Real-World Video -> Programmatic MuJoCo Environment -> Gemini Replication -> Distilled Skill Card for Gemma:
    1. Receives raw video bytes (video/webm or video/mp4) up to ~60s from phone or desktop.
    2. Gemini Teacher watches the video natively, generates a matching custom MuJoCo scene_spec + replication waypoints + Skill Card.
    3. Programmatically builds & loads the custom MuJoCo environment on the EGL thread.
    4. Immediately runs Gemini's replication in the new environment (or Gemma Student if auto_run_gemma=True).
    """
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI or not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key or google-genai SDK not ready.")

    video_bytes = await request.body()
    if not video_bytes or len(video_bytes) < 512:
        raise HTTPException(status_code=400, detail="Video clip is empty or too short.")
    if len(video_bytes) > 19 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Video clip exceeds 19MB inline limit.")

    raw_ct = (request.headers.get("content-type") or "video/webm").split(";")[0].strip().lower()
    mime_type = raw_ct if raw_ct.startswith("video/") else "video/webm"

    env = await run_in_mujoco(get_panda_env)
    robot_jpeg = env.latest_jpeg
    telemetry = env.latest_telemetry
    if robot_jpeg is None or telemetry is None:
        robot_jpeg, telemetry = await run_in_mujoco(env.step_and_render)

    teacher_model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)
    distiller = get_skill_distiller()

    try:
        card = await asyncio.to_thread(
            distiller.distill_from_video,
            client,
            genai_types,
            teacher_model,
            video_bytes,
            mime_type,
            env.task_id,
            telemetry,
            robot_jpeg,
            instruction,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini Video Teacher failed: {exc}") from exc

    # Step 2: Programmatically generate & load the custom MuJoCo environment matching the video!
    scene_info: Optional[dict[str, Any]] = None
    if card.get("scene_spec"):
        try:
            scene_info = await run_in_mujoco(env.load_custom_scene, card["scene_spec"], card["name"])
        except Exception as exc:
            scene_info = {"error": str(exc)}

    _, fresh_tel = await run_in_mujoco(env.step_and_render)

    # Step 3: Watch Gemini replicate the task in the newly generated environment (or run Gemma directly if requested)
    gemma_result: Optional[dict[str, Any]] = None
    if auto_run_gemma:
        try:
            gemma_result = await asyncio.to_thread(
                distiller.run_gemma_student,
                client,
                teacher_model,
                card,
                fresh_tel,
            )
            env.queue_waypoint_plan(
                waypoints=gemma_result["waypoints"],
                instruction=f"[Video→Gemma] {card['name']}",
                target_object=gemma_result["target_object"],
                destination=gemma_result["destination"],
                skill_name=f"gemma:{card['id']}",
                constraints=card.get("constraints"),
            )
        except Exception as exc:
            gemma_result = {"error": str(exc)}
    elif card.get("gemini_waypoints"):
        env.queue_waypoint_plan(
            waypoints=card["gemini_waypoints"],
            instruction=f"[Gemini Replicating Video] {card['name']}",
            target_object=card["target_object"],
            destination=card["destination"],
            skill_name=f"gemini_video:{card['id']}",
            constraints=card.get("constraints"),
        )

    # Thread-safe push notification to desktop viewers using each socket's send lock
    payload = {
        "type": "video_imitation_event",
        "skill": card,
        "scene": scene_info,
        "gemma": gemma_result,
    }
    for ws_client, lock in list(_desktop_ws_clients.items()):
        try:
            async with lock:
                await ws_client.send_json(payload)
        except Exception:
            pass

    return {
        "skill": card,
        "scene": scene_info,
        "gemma": gemma_result,
        "video_kb": round(len(video_bytes) / 1024, 1),
    }


@app.post("/api/ghost/gemma-run")
async def ghost_gemma_run(req: GemmaRunRequest) -> dict[str, Any]:
    """Student Step: Gemma executes a distilled Skill Card with ZERO VISION and ZERO RETRAINING."""
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI or not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key or google-genai SDK not ready.")

    distiller = get_skill_distiller()
    card = distiller.get_skill(req.skill_id)
    if not card:
        raise HTTPException(status_code=404, detail="Distilled skill not found.")

    env = await run_in_mujoco(get_panda_env)
    if card.get("task_id") == "custom_video" and card.get("scene_spec"):
        await run_in_mujoco(env.load_custom_scene, card["scene_spec"], card["name"])
    elif card.get("task_id") and card["task_id"] != env.task_id:
        await run_in_mujoco(env.switch_task, str(card["task_id"]))

    _, telemetry = await run_in_mujoco(env.step_and_render)

    fallback_model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)
    try:
        result = await asyncio.to_thread(
            distiller.run_gemma_student,
            client,
            fallback_model,
            card,
            telemetry,
        )
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemma Student inference failed: {exc}") from exc

    status = env.queue_waypoint_plan(
        waypoints=result["waypoints"],
        instruction=f"[Gemma Student] {card['name']}",
        target_object=result["target_object"],
        destination=result["destination"],
        skill_name=f"gemma:{card['id']}",
        constraints=card.get("constraints"),
    )
    return {
        **result,
        "skill_name": card["name"],
        "status": status,
    }


@app.get("/api/ghost/tasks")
async def ghost_list_tasks() -> list[dict[str, str]]:
    from ghost_operator.panda_env import TASK_SCENES
    return [
        {"id": tid, "name": info["name"], "description": info["description"]}
        for tid, info in TASK_SCENES.items()
    ]


@app.post("/api/ghost/vision-act")
async def ghost_vision_act(req: GhostVisionRequest) -> dict[str, Any]:
    """
    Multimodal Gemini Vision Reasoning & Act loop:
    Sees BOTH the human (live webcam) AND the MuJoCo Franka Panda workspace,
    reasons about gestures/intent/failures, and executes verified robot skills.
    """
    load_dotenv(ENV_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    if not HAS_GENAI or not api_key:
        raise HTTPException(status_code=503, detail="Gemini API key or google-genai SDK not ready.")

    env = await run_in_mujoco(get_panda_env)
    robot_jpeg = env.latest_jpeg
    telemetry = env.latest_telemetry
    if robot_jpeg is None or telemetry is None:
        robot_jpeg, telemetry = await run_in_mujoco(env.step_and_render)

    contents: list[Any] = []
    cam_b64 = req.webcam_b64 or _latest_phone_snapshot_b64()
    if cam_b64:
        raw_cam = cam_b64.split(",")[-1].strip()
        try:
            contents.append(genai_types.Part.from_bytes(data=base64.b64decode(raw_cam), mime_type="image/jpeg"))
        except Exception:
            pass
    contents.append(genai_types.Part.from_bytes(data=robot_jpeg, mime_type="image/jpeg"))

    current_task = telemetry.get("taskId", "cube_sort")
    current_task_name = telemetry.get("taskName", "Cube Sorting")

    prompt = f"""You are Modular Robotics, an embodied AI vision-language-action controller with AGENTIC MEMORY for a real 7-DOF Franka Emika Panda robot in MuJoCo.
{'Image 1: Live webcam of the human operator. Image 2: Live MuJoCo camera view.' if req.webcam_b64 else 'Image 1: Live MuJoCo camera view of the Franka Emika Panda arm and workspace objects (no webcam connected — follow the spoken/typed command!).'}
Active MuJoCo Task: {current_task} ({current_task_name})
Available Tasks: cube_sort (Cubes & bin), cloth_fold (Articulated cloth towel), drawer_store (Sliding cabinet drawer + gold cube), obstacle_clear (Barrier blocking red cube), tower_build (3-block vertical stack).
Current MuJoCo telemetry: {json.dumps({"taskId": current_task, "objects": telemetry["objects"], "binPos": telemetry["binPos"], "eePos": telemetry["eePos"], "status": telemetry["status"]})}
AGENTIC MEMORY (last instructions, outcomes, failures & learned lessons): {json.dumps(env.memory.to_prompt_context())}
Human voice/text instruction: {req.instruction or 'Check Agentic Memory and the workspace, then execute the appropriate next action.'}

Return STRICT JSON:
{{
  "human_observation": "What the human said or did",
  "robot_observation": "Current state of the Panda arm and workspace in the MuJoCo image",
  "reasoning": "Why you chose this robotic action (referencing Agentic Memory if retrying or continuing)",
  "task_id": "cube_sort" | "cloth_fold" | "drawer_store" | "obstacle_clear" | "tower_build" | null,
  "skill": "pick_and_hold" | "pick_and_place" | "custom_plan" | "clean_all" | "fold_cloth" | "open_drawer" | "close_drawer" | "store_in_drawer" | "clear_obstacle" | "clear_and_pick" | "build_tower" | "push_object" | "move_relative" | "open_gripper" | "close_gripper" | "raise_arm" | "wave" | "reach_to" | "home" | "reset",
  "target_object": "red_cube" | "blue_cube" | "gold_cube" | "cloth_grasp_tab" | "drawer_handle" | "barrier_block",
  "destination": "target_bin" | "red_cube" | "blue_cube" | "gold_cube" | "drawer" | null,
  "direction": "left" | "right" | "up" | "down" | "forward" | "back" | null,
  "custom_xyz": [0.42, 0.0, 0.30],
  "waypoints": null,
  "constraints": [
    {{"op": "z_above", "object": "red_cube", "value": 0.16}},
    {{"op": "gripper_state", "value": "closed"}}
  ]
}}

RULES:
- Use AGENTIC MEMORY to resolve contextual instructions like "retry that", "do the next cube", "fix what failed", or "finish what I asked".
- RUNTIME CONSTRAINTS: For EVERY command, you may output a "constraints" array evaluated directly by MuJoCo's 500Hz physics engine (zero eval). Allowed ops:
  * {{"op": "z_above", "object": "<obj>", "value": <meters>}}
  * {{"op": "z_below", "object": "<obj>", "value": <meters>}}
  * {{"op": "gripper_state", "value": "closed" | "open"}}
  * {{"op": "xy_near", "object": "<obj>", "target": "<obj_or_target_bin_or_[x,y]>", "tol": <meters>}}
  * {{"op": "xy_far", "object": "<obj>", "target": "<obj_or_target_bin_or_[x,y]>", "tol": <meters>}}
  * {{"op": "ee_near", "target": "<obj_or_[x,y,z]>", "tol": <meters>}}
  * {{"op": "drawer_open", "value": 0.08}} | {{"op": "drawer_closed", "value": 0.05}}
- IMPORTANT: If the user says "pick up and hold", "hold the cube mid-air", "lift the cube and do not release", or "grab without dropping", use skill="pick_and_hold" (or skill="custom_plan" with waypoints ending with gripper="closed") AND emit constraints [{{"op": "z_above", "object": "<cube>", "value": 0.16}}, {{"op": "gripper_state", "value": "closed"}}].
- For ANY novel multi-step request not covered by a preset skill (e.g. "lift the red cube, carry it above the blue cube, and hold it there without releasing" or "move the gold cube far from the bin"), use skill="custom_plan" with explicit 3D "waypoints" (approach z+0.14 open -> descend z=0.025 open -> grasp z=0.025 closed hold=22 -> lift z=0.28 closed -> ...) AND matching "constraints"!
- If the user asks for a task that lives in another scene (e.g., "fold the cloth", "open the drawer", "clear the obstacle", "build a tower"), set "task_id" to that task so the simulator switches automatically before executing the skill!
- "fold the cloth / fold the towel" -> task_id="cloth_fold", skill="fold_cloth".
- "open the drawer" -> task_id="drawer_store", skill="open_drawer".
- "close the drawer" -> task_id="drawer_store", skill="close_drawer".
- "put/store the gold cube in the drawer" -> task_id="drawer_store", skill="store_in_drawer".
- "clear the barrier / move the obstacle" -> task_id="obstacle_clear", skill="clear_obstacle".
- "clear the barrier and pick/deliver the red cube" -> task_id="obstacle_clear", skill="clear_and_pick".
- "build a 3-block tower / stack all 3 cubes" -> task_id="tower_build", skill="build_tower".
- "pick up the red cube / put blue cube in the bin" -> skill="pick_and_place", target_object="red_cube" (or blue_cube/gold_cube), destination="target_bin".
- "stack the blue cube on the red cube" -> skill="pick_and_place", target_object="blue_cube", destination="red_cube".
- "clean up / put all cubes in the bin" -> skill="clean_all".
- "push the blue cube left/right/forward" -> skill="push_object", target_object="blue_cube", direction="left".
- "move arm left/right/up/down/forward/back" -> skill="move_relative", direction="...".
- "open/close gripper" -> skill="open_gripper" or "close_gripper".
- "raise arm" -> skill="raise_arm"; "wave" -> skill="wave"; "reset" -> skill="reset"; "go home" -> skill="home".
"""
    contents.append(prompt)

    model_name = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or GEMINI_MODEL
    client = genai.Client(api_key=api_key)
    try:
        resp = client.models.generate_content(
            model=model_name,
            contents=contents,
            config=genai_types.GenerateContentConfig(
                temperature=0.1,
                response_mime_type="application/json",
            ),
        )
        parsed = json.loads((getattr(resp, "text", None) or "{}").strip())
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Gemini Vision-Act error: {exc}") from exc

    requested_task = parsed.get("task_id")
    if isinstance(requested_task, str) and requested_task and requested_task != env.task_id:
        await run_in_mujoco(env.switch_task, requested_task)

    skill = str(parsed.get("skill", "home"))
    target_obj = str(parsed.get("target_object", "red_cube"))
    custom_xyz = parsed.get("custom_xyz") if isinstance(parsed.get("custom_xyz"), list) else None
    destination = parsed.get("destination") if isinstance(parsed.get("destination"), str) else None
    direction = parsed.get("direction") if isinstance(parsed.get("direction"), str) else None
    custom_waypoints = parsed.get("waypoints") if isinstance(parsed.get("waypoints"), list) else None
    runtime_constraints = parsed.get("constraints") if isinstance(parsed.get("constraints"), list) else None

    if skill == "custom_plan" and custom_waypoints:
        status = env.queue_waypoint_plan(
            waypoints=custom_waypoints,
            instruction=req.instruction or f"Custom plan on {target_obj}",
            target_object=target_obj,
            destination=destination or "custom",
            skill_name="custom_plan",
            constraints=runtime_constraints,
        )
    else:
        status = env.queue_skill(
            skill,
            target_obj,
            custom_xyz,
            destination,
            direction,
            instruction=req.instruction or f"{skill} {target_obj}",
            constraints=runtime_constraints,
        )

    return {
        "human_observation": parsed.get("human_observation", ""),
        "robot_observation": parsed.get("robot_observation", ""),
        "reasoning": parsed.get("reasoning", ""),
        "skill": skill,
        "target_object": target_obj,
        "task_id": env.task_id,
        "constraints": runtime_constraints or [],
        "status": status,
    }


@app.post("/api/ghost/memory/clear")
async def ghost_memory_clear() -> dict[str, Any]:
    env = await run_in_mujoco(get_panda_env)
    env.memory.clear()
    return {"cleared": True}


@app.post("/api/ghost/record/start")
async def ghost_record_start(req: GhostRecordStartRequest) -> dict[str, Any]:
    env = await run_in_mujoco(get_panda_env)
    env.start_recording(req.instruction)
    return {"recording": True}


@app.post("/api/ghost/record/stop")
async def ghost_record_stop() -> dict[str, Any]:
    env = await run_in_mujoco(get_panda_env)
    ep = env.stop_recording()
    return {"recording": False, "episode": ep}


@app.post("/api/ghost/record/replay/{episode_id}")
async def ghost_record_replay(episode_id: str) -> dict[str, Any]:
    env = await run_in_mujoco(get_panda_env)
    ok = env.start_replay(episode_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Episode not found")
    return {"replaying": True, "episode_id": episode_id}


@app.get("/api/ghost/episodes")
async def ghost_list_episodes() -> list[dict[str, Any]]:
    env = await run_in_mujoco(get_panda_env)
    return env.episodes


@app.get("/api/ghost/episodes/{episode_id}/export")
async def ghost_export_episode(episode_id: str) -> PlainTextResponse:
    env = await run_in_mujoco(get_panda_env)
    jsonl = env.get_episode_jsonl(episode_id)
    if jsonl is None:
        raise HTTPException(status_code=404, detail="Episode not found")
    return PlainTextResponse(
        content=jsonl,
        media_type="application/x-ndjson",
        headers={"Content-Disposition": f'attachment; filename="{episode_id}.jsonl"'},
    )


@app.post("/api/trajectories")
def save_trajectory(traj: TrajectoryUpload) -> dict[str, Any]:
    safe_id = "".join(c for c in traj.id if c.isalnum() or c in ("-", "_"))
    out_path = DATA_DIR / f"{safe_id}.json"
    out_path.write_text(traj.model_dump_json(indent=2), encoding="utf-8")
    return {"saved": True, "path": str(out_path.name), "frameCount": traj.frameCount}


@app.get("/api/trajectories")
def list_trajectories() -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = []
    for p in sorted(DATA_DIR.glob("*.json"), reverse=True):
        try:
            data = json.loads(p.read_text(encoding="utf-8"))
            items.append({
                "id": data.get("id"),
                "name": data.get("name"),
                "durationMs": data.get("durationMs"),
                "frameCount": data.get("frameCount"),
            })
        except Exception:
            continue
    return items


# Production one-port serving (Google Cloud Run): serve built Vite frontend (`dist/`) directly from FastAPI
DIST_DIR = Path(__file__).resolve().parent.parent / "dist"
if DIST_DIR.exists():
    assets_dir = DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/phone.html")
    def serve_phone_page() -> FileResponse:
        return FileResponse(str(DIST_DIR / "phone.html"))

    @app.get("/")
    def serve_index_page() -> FileResponse:
        return FileResponse(str(DIST_DIR / "index.html"))


