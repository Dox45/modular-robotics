import json
import re
import time
from pathlib import Path
from typing import Any, Optional

SKILLS_PATH = Path(__file__).resolve().parent.parent / "data" / "distilled_skills.json"
SKILLS_PATH.parent.mkdir(parents=True, exist_ok=True)


def _extract_json_block(text: str) -> dict[str, Any]:
    raw = (text or "").strip()
    # Strip markdown code fences if present (common with Gemma text output)
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", raw, flags=re.DOTALL)
    if fence:
        raw = fence.group(1).strip()
    else:
        start = raw.find("{")
        end = raw.rfind("}")
        if start != -1 and end != -1 and end > start:
            raw = raw[start : end + 1]
    return json.loads(raw)


def resolve_gemma_model(client: Any, fallback_model: str) -> tuple[str, bool]:
    """Finds the best available Gemma 3 model on this API key (prefers 27b -> 12b -> 4b)."""
    preferred_order = [
        "gemma-4-26b-a4b-it",
        "gemma-4-31b-it",
        "gemma-3-27b-it",
        "gemma-3-12b-it",
        "gemma-3-4b-it",
        "gemma-3-1b-it",
    ]
    try:
        available: set[str] = set()
        for m in client.models.list():
            name = str(getattr(m, "name", "")).replace("models/", "")
            if "gemma" in name.lower():
                available.add(name)
        for cand in preferred_order:
            if cand in available:
                return cand, True
        if available:
            return sorted(available)[0], True
    except Exception:
        pass
    return fallback_model, False


class SkillDistiller:
    """
    Gemini (Multimodal Teacher) -> Gemma (Vision-Free Student) In-Context Policy Distillation.
    Zero gradient updates / zero finetuning: Gemini distills visual demonstrations into
    compact object-centric symbolic Skill Cards; Gemma reads ONLY the Skill Card + numeric
    MuJoCo coordinates and synthesizes adapted 3D waypoint plans for novel object layouts.
    """

    def __init__(self) -> None:
        self.skills: list[dict[str, Any]] = []
        self._load()

    def _load(self) -> None:
        if SKILLS_PATH.exists():
            try:
                data = json.loads(SKILLS_PATH.read_text(encoding="utf-8"))
                if isinstance(data, list):
                    self.skills = data
            except Exception:
                self.skills = []

    def _save(self) -> None:
        try:
            SKILLS_PATH.write_text(json.dumps(self.skills, indent=2), encoding="utf-8")
        except Exception:
            pass

    def list_skills(self) -> list[dict[str, Any]]:
        return list(self.skills)

    def get_skill(self, skill_id: str) -> Optional[dict[str, Any]]:
        for s in self.skills:
            if s.get("id") == skill_id:
                return s
        return None

    def delete_skill(self, skill_id: str) -> bool:
        before = len(self.skills)
        self.skills = [s for s in self.skills if s.get("id") != skill_id]
        if len(self.skills) != before:
            self._save()
            return True
        return False

    def save_skill(self, card: dict[str, Any]) -> dict[str, Any]:
        self.skills.insert(0, card)
        self.skills = self.skills[:24]
        self._save()
        return card

    def distill_with_gemini(
        self,
        client: Any,
        genai_types: Any,
        teacher_model: str,
        task_id: str,
        instruction: str,
        telemetry: dict[str, Any],
        robot_jpeg: Optional[bytes],
        episode_summary: Optional[dict[str, Any]] = None,
        human_jpeg: Optional[bytes] = None,
    ) -> dict[str, Any]:
        """Teacher step: Gemini watches the workspace/demonstration and distills an object-relative Skill Card."""
        contents: list[Any] = []
        if human_jpeg:
            contents.append(genai_types.Part.from_bytes(data=human_jpeg, mime_type="image/jpeg"))
        if robot_jpeg:
            contents.append(genai_types.Part.from_bytes(data=robot_jpeg, mime_type="image/jpeg"))

        prompt = f"""You are the GEMINI TEACHER in a Teacher->Student robotics distillation pipeline (Modular Robotics).
Your job is to distill a robotic manipulation demonstration into a compact, VISION-FREE, OBJECT-CENTRIC Skill Card
so a lightweight text-only GEMMA STUDENT (which has NO camera and NO fine-tuning) can execute this skill even when
objects move to completely new positions!

Task ID: {task_id}
Instruction: {instruction}
Current MuJoCo state: {json.dumps({"objects": telemetry.get("objects", {}), "binPos": telemetry.get("binPos", []), "eePos": telemetry.get("eePos", [])})}
Recorded demonstration keyframes (if any): {json.dumps(episode_summary or "Synthesize optimal canonical demonstration from the workspace image and state")}

Return STRICT JSON with this exact schema:
{{
  "name": "Short human-readable skill title (3-6 words)",
  "description": "1-sentence explanation of the strategy",
  "target_object": "primary object key from telemetry.objects (e.g. red_cube, blue_cube, gold_cube, cloth_edge, drawer_handle, barrier_block)",
  "destination": "target_bin or another object key or 'workspace_offset'",
  "relative_phases": [
    {{
      "phase": "approach | descend | grasp | lift | transport | place | release | retreat | pull | push",
      "ref": "target_object | destination | fixed",
      "offset": [dx, dy, dz],
      "gripper": "open | closed",
      "hold": 4,
      "note": "Brief reason for this step"
    }}
  ],
  "generalization_rule": "1-sentence rule explaining how to adapt coordinates when object positions change",
  "constraints": [
    {{"op": "xy_near", "object": "red_cube", "target": "target_bin", "tol": 0.13}}
  ]
}}

CRITICAL PHYSICS RULES (Franka Emika Panda in MuJoCo):
- Cubes are 44mm tall (center z=0.022m). Grasp center offset dz=0.003m (z~0.025m), approach dz=+0.13m, lift dz=+0.22m.
- Gripper MUST hold >=12 steps when closing to build contact force before lifting.
- Always include an open-gripper approach above the object, vertical descend, closed-gripper grasp hold, vertical lift, transport, place, open-gripper release hold, and vertical retreat.
"""
        contents.append(prompt)

        resp = client.models.generate_content(
            model=teacher_model,
            contents=contents,
            config=genai_types.GenerateContentConfig(
                temperature=0.1,
                response_mime_type="application/json",
            ),
        )
        parsed = _extract_json_block(getattr(resp, "text", "") or "{}")

        card = {
            "id": f"skill-{int(time.time() * 1000)}",
            "name": str(parsed.get("name") or instruction[:40] or "Distilled Skill"),
            "task_id": task_id,
            "instruction": instruction,
            "description": str(parsed.get("description") or ""),
            "target_object": str(parsed.get("target_object") or "red_cube"),
            "destination": str(parsed.get("destination") or "target_bin"),
            "relative_phases": parsed.get("relative_phases") or [],
            "generalization_rule": str(parsed.get("generalization_rule") or ""),
            "constraints": parsed.get("constraints") if isinstance(parsed.get("constraints"), list) else [],
            "teacher_model": teacher_model,
            "source_episode_id": episode_summary.get("episode_id") if episode_summary else None,
            "created_at": int(time.time()),
        }
        return self.save_skill(card)

    def distill_from_video(
        self,
        client: Any,
        genai_types: Any,
        teacher_model: str,
        video_bytes: bytes,
        mime_type: str,
        current_task_id: str,
        telemetry: dict[str, Any],
        robot_jpeg: Optional[bytes],
        instruction: Optional[str] = None,
    ) -> dict[str, Any]:
        """
        Real-World Video-to-Robot Imitation (Teacher Step):
        Gemini natively watches a short real-world video of a human demonstrating a manipulation task,
        maps the human's intent/trajectory to the MuJoCo Franka Panda workspace, and distills a
        vision-free Skill Card + runtime constraints for Gemma Student to execute without retraining.
        """
        contents: list[Any] = [
            genai_types.Part.from_bytes(data=video_bytes, mime_type=mime_type),
        ]
        if robot_jpeg:
            contents.append(genai_types.Part.from_bytes(data=robot_jpeg, mime_type="image/jpeg"))

        prompt = f"""You are the GEMINI TEACHER in Modular Robotics — a Real-World Video-to-Sim-to-Policy system.
Input 1: A real-world video (up to 60s) of a human demonstrating a physical manipulation task.
Optional user instruction: {instruction or "Watch the human video carefully, recreate the matching tabletop environment in MuJoCo, replicate the task with the Franka Panda arm, and distill a vision-free Skill Card for Gemma."}

You will do THREE things in one structured JSON response:
1. **scene_spec**: Programmatically design a clean MuJoCo tabletop environment matching the real-world objects in the video!
   - Workspace bounds for Franka Emika Panda: x in [0.38, 0.56], y in [-0.26, 0.26].
   - Use simple MuJoCo primitives: "box" (size=[half_x, half_y, half_z]), "cylinder" (size=[radius, half_height]), or "sphere" (size=[radius]).
   - Keep graspable object half-width <= 0.028m (total width <= 5.6cm) so Panda's 8cm parallel jaw gripper can firmly grasp it!
   - Set "movable": true for objects the robot manipulates, and "movable": false for coasters/mats/platforms.
   - Set "include_bin": true if the task places something into a container/box/tray (default bin_pos=[0.48, 0.24]), else false.
2. **gemini_waypoints**: Exact 3D waypoint trajectory for the Franka Panda arm to replicate the human's video task in the scene_spec you just designed!
   - Always approach at z=obj_z+0.14 (gripper="open"), descend to z=obj_z+0.003 (gripper="open", hold=8), grasp at z=obj_z+0.003 (gripper="closed", hold=22), lift to z=0.26 (gripper="closed", hold=8), etc.
   - If the human held the object mid-air without dropping, keep the final waypoint gripper="closed".
3. **relative_phases + constraints**: Object-centric Skill Card so GEMMA STUDENT (zero vision, zero retraining) can execute this task even after objects move!

Return STRICT JSON:
{{
  "human_video_summary": "1 concise sentence describing exactly what the human did in the real-world video",
  "name": "Short task title (3-6 words)",
  "description": "1-sentence explanation of the replicated task",
  "scene_spec": {{
    "include_bin": true,
    "bin_pos": [0.48, 0.24],
    "objects": [
      {{"name": "red_cup", "shape": "cylinder", "size": [0.022, 0.032], "color": [0.90, 0.20, 0.20, 1.0], "pos": [0.48, -0.14, 0.033], "mass": 0.03, "movable": true}}
    ]
  }},
  "target_object": "primary movable object name from scene_spec.objects",
  "destination": "target_bin or another object name from scene_spec.objects or hold_midair",
  "gemini_waypoints": [
    {{"xyz": [0.48, -0.14, 0.18], "gripper": "open", "hold": 6, "label": "Approach"}},
    {{"xyz": [0.48, -0.14, 0.035], "gripper": "open", "hold": 10, "label": "Descend"}},
    {{"xyz": [0.48, -0.14, 0.035], "gripper": "closed", "hold": 22, "label": "Grasp"}},
    {{"xyz": [0.48, -0.14, 0.26], "gripper": "closed", "hold": 8, "label": "Lift"}}
  ],
  "relative_phases": [
    {{"phase": "approach", "ref": "target_object", "offset": [0.0, 0.0, 0.14], "gripper": "open", "hold": 4, "note": "Hover above object"}},
    {{"phase": "descend", "ref": "target_object", "offset": [0.0, 0.0, 0.003], "gripper": "open", "hold": 8, "note": "Lower fingers around object"}},
    {{"phase": "grasp", "ref": "target_object", "offset": [0.0, 0.0, 0.003], "gripper": "closed", "hold": 22, "note": "Firm grasp"}},
    {{"phase": "lift", "ref": "target_object", "offset": [0.0, 0.0, 0.22], "gripper": "closed", "hold": 8, "note": "Lift clear"}}
  ],
  "generalization_rule": "1-sentence rule for adapting to shifted object coordinates",
  "constraints": [
    {{"op": "z_above", "object": "red_cup", "value": 0.14}}
  ]
}}

Allowed constraint ops: z_above, z_below, gripper_state ("open"|"closed"), xy_near, xy_far, ee_near.
"""
        contents.append(prompt)

        t0 = time.perf_counter()
        resp = client.models.generate_content(
            model=teacher_model,
            contents=contents,
            config=genai_types.GenerateContentConfig(
                temperature=0.1,
                response_mime_type="application/json",
            ),
        )
        teacher_ms = round((time.perf_counter() - t0) * 1000)
        parsed = _extract_json_block(getattr(resp, "text", "") or "{}")

        summary = str(parsed.get("human_video_summary") or "Real-world human demonstration")
        scene_spec = parsed.get("scene_spec") if isinstance(parsed.get("scene_spec"), dict) else None
        gemini_waypoints = parsed.get("gemini_waypoints") if isinstance(parsed.get("gemini_waypoints"), list) else []

        card = {
            "id": f"video-skill-{int(time.time() * 1000)}",
            "name": str(parsed.get("name") or "Video-Imitated Skill"),
            "task_id": "custom_video" if scene_spec else current_task_id,
            "instruction": instruction or summary,
            "description": str(parsed.get("description") or summary),
            "human_video_summary": summary,
            "scene_spec": scene_spec,
            "gemini_waypoints": gemini_waypoints,
            "target_object": str(parsed.get("target_object") or "target_obj"),
            "destination": str(parsed.get("destination") or "target_bin"),
            "relative_phases": parsed.get("relative_phases") or [],
            "generalization_rule": str(parsed.get("generalization_rule") or ""),
            "constraints": parsed.get("constraints") if isinstance(parsed.get("constraints"), list) else [],
            "teacher_model": teacher_model,
            "teacher_latency_ms": teacher_ms,
            "source_type": "real_world_video",
            "created_at": int(time.time()),
        }
        return self.save_skill(card)

    def run_gemma_student(
        self,
        client: Any,
        fallback_model: str,
        skill_card: dict[str, Any],
        telemetry: dict[str, Any],
    ) -> dict[str, Any]:
        """
        Student step: Gemma receives ZERO IMAGES — only the distilled Skill Card text + raw numeric
        MuJoCo object positions — and computes adapted 3D waypoints in-context (no retraining!).
        """
        student_model, is_gemma = resolve_gemma_model(client, fallback_model)

        prompt = f"""You are GEMMA STUDENT — a lightweight, VISION-FREE robotic policy controller.
You have NO camera and NO visual input. You were NOT fine-tuned or retrained.
Instead, you are executing a Skill Card distilled by Gemini Teacher, adapting it to the LIVE numeric coordinates below.

=== DISTILLED SKILL CARD (from Gemini Teacher) ===
{json.dumps({
    "name": skill_card["name"],
    "task_id": skill_card["task_id"],
    "description": skill_card["description"],
    "target_object": skill_card["target_object"],
    "destination": skill_card["destination"],
    "relative_phases": skill_card["relative_phases"],
    "generalization_rule": skill_card["generalization_rule"],
}, indent=2)}

=== LIVE NUMERIC MUJOCO STATE (ZERO VISION) ===
{json.dumps({
    "taskId": telemetry.get("taskId"),
    "eePos": telemetry.get("eePos"),
    "objects": telemetry.get("objects"),
    "binPos": telemetry.get("binPos"),
}, indent=2)}

Compute the EXACT adapted 3D [x, y, z] waypoint list for the Franka Emika Panda end-effector by adding each phase's offset to the LIVE reference position (target_object position from objects, or destination position from binPos / objects).
Clamp coordinates safely inside workspace bounds: x in [0.25, 0.70], y in [-0.34, 0.34], z in [0.020, 0.58].

Respond with ONLY valid JSON (no prose outside JSON):
{{
  "reasoning": "1 concise sentence showing how you adapted the coordinates to the live state without vision",
  "target_object": "{skill_card['target_object']}",
  "destination": "{skill_card['destination']}",
  "waypoints": [
    {{"xyz": [0.45, 0.0, 0.16], "gripper": "open", "hold": 2, "phase": "approach", "label": "Gemma: approach"}}
  ]
}}
"""
        t0 = time.perf_counter()
        resp = client.models.generate_content(
            model=student_model,
            contents=prompt,
        )
        latency_ms = round((time.perf_counter() - t0) * 1000)
        parsed = _extract_json_block(getattr(resp, "text", "") or "{}")
        waypoints = parsed.get("waypoints")
        if not isinstance(waypoints, list) or len(waypoints) == 0:
            raise ValueError("Gemma Student returned no valid waypoints.")

        return {
            "student_model": student_model,
            "is_gemma": is_gemma,
            "vision_used": False,
            "retrained": False,
            "latency_ms": latency_ms,
            "reasoning": str(parsed.get("reasoning") or "Computed adapted 3D waypoints from distilled Skill Card."),
            "target_object": str(parsed.get("target_object") or skill_card["target_object"]),
            "destination": str(parsed.get("destination") or skill_card["destination"]),
            "waypoints": waypoints,
        }

    def run_gemma_zero_shot(
        self,
        client: Any,
        fallback_model: str,
        instruction: str,
        telemetry: dict[str, Any],
    ) -> dict[str, Any]:
        """
        Ablation Baseline: Gemma receives ONLY the task instruction + raw numeric state
        (NO Gemini-distilled Skill Card, NO physics grasp rules, NO vision).
        """
        student_model, is_gemma = resolve_gemma_model(client, fallback_model)

        prompt = f"""You are a robot controller for a Franka Panda arm.
Task: {instruction}
Live state: {json.dumps({"eePos": telemetry.get("eePos"), "objects": telemetry.get("objects"), "binPos": telemetry.get("binPos")})}

Output ONLY valid JSON with a list of 3D waypoints:
{{
  "waypoints": [
    {{"xyz": [0.45, 0.0, 0.10], "gripper": "open", "hold": 4, "phase": "move", "label": "Move"}}
  ]
}}
"""
        t0 = time.perf_counter()
        resp = client.models.generate_content(model=student_model, contents=prompt)
        latency_ms = round((time.perf_counter() - t0) * 1000)
        parsed = _extract_json_block(getattr(resp, "text", "") or "{}")
        waypoints = parsed.get("waypoints")
        if not isinstance(waypoints, list) or len(waypoints) == 0:
            raise ValueError("Gemma 0-shot returned no valid waypoints.")

        return {
            "student_model": student_model,
            "is_gemma": is_gemma,
            "latency_ms": latency_ms,
            "waypoints": waypoints,
        }

