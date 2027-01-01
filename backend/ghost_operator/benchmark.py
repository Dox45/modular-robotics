import json
import math
import random
import threading
import time
from pathlib import Path
from typing import Any, Optional

from ghost_operator.panda_env import PandaGhostEnv

REPORT_PATH = Path(__file__).resolve().parent.parent / "data" / "benchmark_report.json"
REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)


DEFAULT_BENCHMARK_SKILL: dict[str, Any] = {
    "id": "canonical-cube-sort",
    "name": "Pick Red Cube to Target Bin",
    "task_id": "cube_sort",
    "description": "Approach above red_cube, descend vertically, close gripper firmly, lift, transport to target_bin, lower, release, and retreat.",
    "target_object": "red_cube",
    "destination": "target_bin",
    "relative_phases": [
        {"phase": "approach", "ref": "target_object", "offset": [0.0, 0.0, 0.14], "gripper": "open", "hold": 3, "note": "Hover above cube"},
        {"phase": "descend", "ref": "target_object", "offset": [0.0, 0.0, 0.003], "gripper": "open", "hold": 6, "note": "Align fingers around cube"},
        {"phase": "grasp", "ref": "target_object", "offset": [0.0, 0.0, 0.003], "gripper": "closed", "hold": 20, "note": "Close fingers firmly"},
        {"phase": "lift", "ref": "target_object", "offset": [0.0, 0.0, 0.22], "gripper": "closed", "hold": 5, "note": "Lift vertically"},
        {"phase": "transport", "ref": "destination", "offset": [0.0, 0.0, 0.22], "gripper": "closed", "hold": 5, "note": "Move over bin"},
        {"phase": "place", "ref": "destination", "offset": [0.0, 0.0, 0.10], "gripper": "closed", "hold": 6, "note": "Lower into bin"},
        {"phase": "release", "ref": "destination", "offset": [0.0, 0.0, 0.10], "gripper": "open", "hold": 12, "note": "Open fingers"},
        {"phase": "retreat", "ref": "destination", "offset": [0.0, 0.0, 0.25], "gripper": "open", "hold": 4, "note": "Clear bin"},
    ],
    "generalization_rule": "Replace target_object XY with live red_cube XY and destination XY with live binPos XY.",
    "constraints": [
        {"op": "xy_near", "object": "red_cube", "target": "target_bin", "tol": 0.13},
        {"op": "z_below", "object": "red_cube", "value": 0.08},
    ],
}


def _run_physics_episode(
    env: PandaGhostEnv,
    max_steps: int = 280,
    inject_slip_at_step: Optional[int] = None,
) -> tuple[bool, bool, dict[str, Any]]:
    """
    Steps headless MuJoCo physics until waypoints finish or max_steps elapses.
    Returns (succeeded, slip_injected, last_telemetry).
    """
    tel = env.step_physics_only()
    slipped = False
    for step in range(max_steps):
        if inject_slip_at_step is not None and not slipped and step >= inject_slip_at_step:
            if env.skill_queue and env.skill_queue[0].get("phase") in ("lift", "transport"):
                env.inject_sabotage("slip_grasp")
                slipped = True
                # Raise gripper clear and wait 45 frames (~1.4s) so the dropped cube finishes bouncing/rolling to rest
                env.target_ee = env._get_ee_pos().copy()
                env.target_ee[2] = max(float(env.target_ee[2]), 0.28)
                env.gripper_ctrl = 255.0
                for _ in range(45):
                    tel = env.step_physics_only()
                break
        tel = env.step_physics_only()
        if step > 10 and not env.skill_queue and env.skill_hold_counter == 0:
            break

    # Check physical ground truth: red_cube inside target_bin
    rc = tel["objects"].get("red_cube")
    bp = tel.get("binPos") or [0.48, 0.28, 0.0]
    ok = False
    if rc and len(rc) >= 3:
        dist = math.hypot(rc[0] - bp[0], rc[1] - bp[1])
        ok = dist < 0.13 and rc[2] < 0.085
    return ok, slipped, tel


class BenchmarkRunner:
    """
    Automated Paired Generalization & Ablation Benchmark (100% real MuJoCo physics + real Gemma/Gemini API):
    Evaluates 3 conditions across identical randomized unseen tabletop object layouts:
      1. Gemma 0-Shot (No Vision, No Skill Card) — baseline
      2. Gemma + Distilled Skill Card (No Vision, No Retraining) — in-context transfer
      3. Full System (Skill Card + Runtime Constraints + Mid-Air Slip Auto-Recovery)
    """

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.running = False
        self.progress = {"completed": 0, "total": 0, "stage": "Idle"}
        self.report: Optional[dict[str, Any]] = None
        self._load()

    def _load(self) -> None:
        if REPORT_PATH.exists():
            try:
                self.report = json.loads(REPORT_PATH.read_text(encoding="utf-8"))
            except Exception:
                self.report = None

    def _save(self) -> None:
        if self.report is not None:
            try:
                REPORT_PATH.write_text(json.dumps(self.report, indent=2), encoding="utf-8")
            except Exception:
                pass

    def status(self) -> dict[str, Any]:
        with self.lock:
            return {
                "running": self.running,
                "progress": dict(self.progress),
                "report": self.report,
            }

    def to_markdown(self) -> str:
        rep = self.report
        if not rep:
            return "No benchmark report available yet."
        lines = [
            f"# Modular Robotics — Generalization & Ablation Benchmark ({rep['num_trials']} Randomized Layouts)",
            f"- **Student Model:** `{rep['student_model']}` (Vision: **0 images**, Retraining: **None**)",
            f"- **Skill Card:** {rep['skill_name']}",
            "",
            "| Condition | Vision Calls | Success Rate | Recovery Rate | Mean Latency |",
            "|---|---:|---:|---:|---:|",
        ]
        for row in rep.get("summary", []):
            rec_str = f"{row['recovery_rate_pct']}%" if row.get("recovery_rate_pct") is not None else "—"
            lines.append(
                f"| {row['label']} | {row['vision_calls']} | **{row['success_rate_pct']}%** ({row['successes']}/{row['trials']}) | {rec_str} | {row['mean_latency_ms']} ms |"
            )
        return "\n".join(lines)

    def run_sync(
        self,
        client: Any,
        distiller: Any,
        fallback_model: str,
        skill_card: Optional[dict[str, Any]] = None,
        num_trials: int = 5,
    ) -> dict[str, Any]:
        card = skill_card if (skill_card and skill_card.get("task_id") == "cube_sort") else DEFAULT_BENCHMARK_SKILL
        n = max(2, min(10, int(num_trials)))

        # Generate deterministic unseen (x, y) layouts so all 3 conditions face identical challenges
        rng = random.Random(2027)
        layouts = [
            (round(rng.uniform(0.39, 0.55), 3), round(rng.uniform(-0.22, 0.04), 3))
            for _ in range(n)
        ]

        with self.lock:
            self.running = True
            self.progress = {"completed": 0, "total": n * 3, "stage": "Initializing headless MuJoCo..."}

        # Isolated headless PandaGhostEnv (never touches EGL renderer!)
        env = PandaGhostEnv(width=160, height=90, task_id="cube_sort")
        student_model_name = "gemma"
        done_count = 0

        conditions = [
            ("gemma_zero_shot", "Gemma 0-Shot (No Skill Card)", 0),
            ("gemma_distilled", "Gemma + Distilled Skill Card", 0),
            ("full_recovery", "Full System (+ Constraints & Recovery)", 0),
        ]
        summary_rows: list[dict[str, Any]] = []
        trial_logs: list[dict[str, Any]] = []

        try:
            for cond_key, cond_label, vision_calls in conditions:
                successes = 0
                latencies: list[int] = []
                slips_induced = 0
                slips_recovered = 0

                for idx, (rx, ry) in enumerate(layouts):
                    with self.lock:
                        self.progress = {
                            "completed": done_count,
                            "total": n * 3,
                            "stage": f"{cond_label} — Trial {idx + 1}/{n} (red_cube @ [{rx}, {ry}])",
                        }

                    env.reset()
                    env.randomize_cube_pose("red_cube", rx, ry)
                    tel = env.step_physics_only()

                    ok = False
                    lat_ms = 0
                    recovered_flag = False
                    err_note: Optional[str] = None

                    try:
                        if cond_key == "gemma_zero_shot":
                            res = distiller.run_gemma_zero_shot(
                                client,
                                fallback_model,
                                "Pick up red_cube and place it inside target_bin.",
                                tel,
                            )
                            student_model_name = res["student_model"]
                            lat_ms = int(res["latency_ms"])
                            env.queue_waypoint_plan(
                                res["waypoints"],
                                "[Bench 0-Shot]",
                                "red_cube",
                                "target_bin",
                                "gemma_zero_shot",
                            )
                            ok, _, _ = _run_physics_episode(env)
                        elif cond_key == "gemma_distilled":
                            res = distiller.run_gemma_student(client, fallback_model, card, tel)
                            student_model_name = res["student_model"]
                            lat_ms = int(res["latency_ms"])
                            env.queue_waypoint_plan(
                                res["waypoints"],
                                "[Bench Distilled]",
                                "red_cube",
                                "target_bin",
                                "gemma_distilled",
                                constraints=card.get("constraints"),
                            )
                            ok, _, _ = _run_physics_episode(env)
                        else:
                            # Full System: Gemma + Skill Card + Runtime Constraints + Mid-Air Slip Recovery on odd trials
                            res = distiller.run_gemma_student(client, fallback_model, card, tel)
                            student_model_name = res["student_model"]
                            lat_ms = int(res["latency_ms"])
                            env.queue_waypoint_plan(
                                res["waypoints"],
                                "[Bench Full]",
                                "red_cube",
                                "target_bin",
                                "gemma_full",
                                constraints=card.get("constraints"),
                            )
                            induce_slip = 55 if (idx % 2 == 0) else None
                            ok, slipped, post_tel = _run_physics_episode(env, inject_slip_at_step=induce_slip)
                            if slipped:
                                slips_induced += 1
                            if not ok:
                                # Closed-loop recovery: re-observe live cube coordinates after slip/miss & replan with Gemma!
                                rec_res = distiller.run_gemma_student(client, fallback_model, card, post_tel)
                                lat_ms += int(rec_res["latency_ms"])
                                env.queue_waypoint_plan(
                                    rec_res["waypoints"],
                                    "[Bench Recovery]",
                                    "red_cube",
                                    "target_bin",
                                    "gemma_recovery",
                                    constraints=card.get("constraints"),
                                )
                                ok, _, _ = _run_physics_episode(env)
                                if slipped and ok:
                                    slips_recovered += 1
                                    recovered_flag = True
                    except Exception as exc:
                        err_note = str(exc)[:120]

                    if ok:
                        successes += 1
                    if lat_ms > 0:
                        latencies.append(lat_ms)

                    trial_logs.append({
                        "condition": cond_key,
                        "trial": idx + 1,
                        "cube_xy": [rx, ry],
                        "succeeded": ok,
                        "recovered": recovered_flag,
                        "latency_ms": lat_ms,
                        "error": err_note,
                    })
                    done_count += 1

                mean_lat = round(sum(latencies) / len(latencies)) if latencies else 0
                rec_pct = round(100.0 * slips_recovered / slips_induced, 1) if slips_induced > 0 else None
                summary_rows.append({
                    "condition": cond_key,
                    "label": cond_label,
                    "vision_calls": vision_calls,
                    "trials": n,
                    "successes": successes,
                    "success_rate_pct": round(100.0 * successes / n, 1),
                    "slips_induced": slips_induced,
                    "slips_recovered": slips_recovered,
                    "recovery_rate_pct": rec_pct,
                    "mean_latency_ms": mean_lat,
                })

            result = {
                "timestamp": int(time.time()),
                "num_trials": n,
                "student_model": student_model_name,
                "skill_name": card["name"],
                "layouts": layouts,
                "summary": summary_rows,
                "trials": trial_logs,
            }
            with self.lock:
                self.report = result
                self.progress = {"completed": n * 3, "total": n * 3, "stage": "Completed"}
                self._save()
            return result
        finally:
            with self.lock:
                self.running = False

