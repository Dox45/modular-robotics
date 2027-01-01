import io
import json
import os
import threading
import time
from pathlib import Path
from typing import Any, Optional

os.environ.setdefault("MUJOCO_GL", "egl")

import mujoco
import numpy as np
from PIL import Image

from ghost_operator.memory import AgenticMemory

PANDA_DIR = (
    Path(__file__).resolve().parent.parent
    / "assets"
    / "mujoco_menagerie"
    / "franka_emika_panda"
)
EPISODE_DIR = Path(__file__).resolve().parent.parent / "data" / "panda_episodes"
EPISODE_DIR.mkdir(parents=True, exist_ok=True)

TASK_SCENES: dict[str, dict[str, str]] = {
    "cube_sort": {
        "name": "Cube Sorting",
        "xml": str(PANDA_DIR / "ghost_scene.xml"),
        "description": "Pick, sort, and recover colored cubes into the target bin.",
    },
    "cloth_fold": {
        "name": "Cloth Folding",
        "xml": str(PANDA_DIR / "scene_cloth_fold.xml"),
        "description": "Grasp the articulated fabric edge and fold the towel cleanly in half.",
    },
    "drawer_store": {
        "name": "Articulated Drawer",
        "xml": str(PANDA_DIR / "scene_drawer.xml"),
        "description": "Pull open a sliding cabinet drawer, store the gold cube inside, and close it.",
    },
    "obstacle_clear": {
        "name": "Obstacle Clearing",
        "xml": str(PANDA_DIR / "scene_obstacle.xml"),
        "description": "Remove a tall barrier blocking the workspace, then deliver the red cube.",
    },
    "tower_build": {
        "name": "3-Block Tower",
        "xml": str(PANDA_DIR / "ghost_scene.xml"),
        "description": "Precision 3-tier vertical stacking (red base, blue middle, gold top).",
    },
    "custom_video": {
        "name": "Video Environment",
        "xml": str(PANDA_DIR / "scene_custom_video.xml"),
        "description": "Programmatically synthesized MuJoCo environment matching your real-world video.",
    },
}

HOME_QPOS = np.array([0.0, 0.0, 0.0, -1.57079, 0.0, 1.57079, -0.7853], dtype=np.float64)


class PandaGhostEnv:
    """
    Modular Robotics — Multi-Task 7-DOF Franka Emika Panda MuJoCo Environment:
    - 5 real-physics manipulation tasks (Cubes, Cloth Folding, Articulated Drawer, Obstacle Clearing, 3-Block Tower)
    - 6-DOF Damped-Least-Squares Jacobian IK (vertical gripper constraint)
    - Real-time human webcam mirroring
    - Closed-loop failure detection + Agentic Memory
    - Sim2Sim / LeRobot-format 7-DOF episode recorder & replayer
    """

    def __init__(self, width: int = 960, height: int = 540, task_id: str = "cube_sort") -> None:
        self.lock = threading.Lock()
        self._is_osmesa = os.environ.get("MUJOCO_GL", "").lower() == "osmesa"
        # 4 vCPU / 4 GiB Cloud Run OSMesa: crisp 854x480 + 2x MSAA (smooth edges, no heavy 2048px software shadows)
        self.width = min(width, 854) if self._is_osmesa else width
        self.height = min(height, 480) if self._is_osmesa else height
        self.task_id = task_id if task_id in TASK_SCENES else "cube_sort"
        self.camera_name = "front_cam"
        self.mirror_enabled = True
        self.auto_recovery_enabled = True
        self.max_recovery_attempts = 3
        self.memory = AgenticMemory()

        # Runtime state
        self.model: Any = None
        self.data: Any = None
        self.renderer: Any = None
        self._renderer_dirty = True
        self.hand_body_id = -1
        self.left_finger_id = -1
        self.right_finger_id = -1
        self.cube_body_ids: dict[str, int] = {}
        self.bin_body_id = -1
        self.cloth_base_id = -1
        self.cloth_edge_id = -1
        self.drawer_handle_id = -1
        self.drawer_tray_id = -1
        self.drawer_joint_id = -1
        self.barrier_body_id = -1

        self.target_ee = np.array([0.42, 0.0, 0.42], dtype=np.float64)
        self.expected_ee = self.target_ee.copy()
        self.target_wrist_roll = -0.7853
        self.gripper_ctrl = 255.0
        self.prediction_error = 0.0
        self.status_text = "Ready"
        self.skill_queue: list[dict[str, Any]] = []
        self.active_constraints: list[dict[str, Any]] = []
        self.skill_hold_counter = 0
        self.last_sabotage: Optional[str] = None
        self.pending_recovery: Optional[dict[str, Any]] = None
        self.recovery_in_progress = False
        self.latest_jpeg: Optional[bytes] = None
        self.latest_telemetry: Optional[dict[str, Any]] = None

        # Transferable Policy Recorder (LeRobot-ready JSONL)
        self.is_recording = False
        self.record_start_time = 0.0
        self.record_instruction = "Modular Robotics demonstration"
        self.current_frames: list[dict[str, Any]] = []
        self.episodes: list[dict[str, Any]] = []
        self.replay_frames: Optional[list[dict[str, Any]]] = None
        self.replay_index = 0

        self._load_scene(self.task_id)

    def _safe_body_id(self, name: str) -> int:
        return int(mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_BODY, name))

    def _load_scene(self, task_id: str) -> None:
        scene_cfg = TASK_SCENES.get(task_id, TASK_SCENES["cube_sort"])
        self.task_id = task_id if task_id in TASK_SCENES else "cube_sort"

        # NEVER touch EGL / mujoco.Renderer here — defer recreation to step_and_render() on the dedicated EGL thread!
        self.model = mujoco.MjModel.from_xml_path(scene_cfg["xml"])
        if self._is_osmesa:
            self.model.vis.quality.shadowsize = 0
            self.model.vis.quality.offsamples = 2
        self.data = mujoco.MjData(self.model)
        self._renderer_dirty = True

        self.hand_body_id = self._safe_body_id("hand")
        self.left_finger_id = self._safe_body_id("left_finger")
        self.right_finger_id = self._safe_body_id("right_finger")

        self.cube_body_ids = {}
        for cname in ("red_cube", "blue_cube", "gold_cube"):
            bid = self._safe_body_id(cname)
            if bid != -1:
                self.cube_body_ids[cname] = bid

        self.bin_body_id = self._safe_body_id("target_bin")
        self.cloth_base_id = self._safe_body_id("cloth_base")
        self.cloth_edge_id = self._safe_body_id("cloth_edge")
        self.drawer_handle_id = self._safe_body_id("drawer_handle")
        self.drawer_tray_id = self._safe_body_id("drawer_tray")
        self.drawer_joint_id = int(mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_JOINT, "drawer_slide"))
        self.barrier_body_id = self._safe_body_id("barrier_block")

        self._reset_unlocked()
        self.status_text = f"Loaded task: {scene_cfg['name']}"

    def switch_task(self, task_id: str) -> str:
        with self.lock:
            if task_id not in TASK_SCENES:
                task_id = "cube_sort"
            self._load_scene(task_id)
            return TASK_SCENES[task_id]["name"]

    def load_custom_scene(self, scene_spec: dict[str, Any], scene_name: str = "Video Environment") -> dict[str, Any]:
        """Programmatically builds a custom MuJoCo MJCF environment from Gemini's scene_spec and loads it live."""
        from ghost_operator.scene_builder import build_mjcf_from_spec

        with self.lock:
            xml_path, movable_names, _ = build_mjcf_from_spec(scene_spec)
            TASK_SCENES["custom_video"]["xml"] = str(xml_path)
            TASK_SCENES["custom_video"]["name"] = scene_name[:32]
            self._load_scene("custom_video")

            for obj in scene_spec.get("objects") or []:
                if not isinstance(obj, dict):
                    continue
                raw = str(obj.get("name") or "")
                cleaned = "".join(c if (c.isalnum() or c == "_") else "_" for c in raw.lower()).strip("_")[:28]
                if cleaned:
                    bid = self._safe_body_id(cleaned)
                    if bid != -1:
                        self.cube_body_ids[cleaned] = bid
            for mname in movable_names:
                bid = self._safe_body_id(mname)
                if bid != -1:
                    self.cube_body_ids[mname] = bid

            self.status_text = f"Generated scene: {scene_name}"
            return {
                "taskId": "custom_video",
                "taskName": TASK_SCENES["custom_video"]["name"],
                "objects": list(self.cube_body_ids.keys()),
            }

    def _reset_unlocked(self) -> None:
        mujoco.mj_resetData(self.model, self.data)
        self.data.qpos[:7] = HOME_QPOS
        self.data.qpos[7:9] = [0.04, 0.04]
        self.data.ctrl[:7] = HOME_QPOS
        self.data.ctrl[7] = 255.0
        mujoco.mj_forward(self.model, self.data)

        self.target_ee = self._get_ee_pos().copy()
        self.expected_ee = self.target_ee.copy()
        self.target_wrist_roll = -0.7853
        self.gripper_ctrl = 255.0
        self.skill_queue.clear()
        self.active_constraints.clear()
        self.replay_frames = None
        self.last_sabotage = None
        self.pending_recovery = None
        self.recovery_in_progress = False
        self.status_text = "Ready"

    def reset(self) -> None:
        with self.lock:
            self._reset_unlocked()

    def _get_ee_pos(self) -> np.ndarray:
        l_pos = self.data.xpos[self.left_finger_id]
        r_pos = self.data.xpos[self.right_finger_id]
        hand_mat = self.data.xmat[self.hand_body_id].reshape(3, 3)
        return 0.5 * (l_pos + r_pos) + hand_mat[:, 2] * 0.045

    def _solve_dls_ik_step(self, target_pos: np.ndarray, wrist_roll: float) -> np.ndarray:
        cur_pos = self._get_ee_pos()
        err_pos = target_pos - cur_pos
        err_norm = float(np.linalg.norm(err_pos))
        if err_norm > 0.10:
            err_pos = err_pos * (0.10 / err_norm)

        hand_mat = self.data.xmat[self.hand_body_id].reshape(3, 3)
        cur_z = hand_mat[:, 2]
        desired_z = np.array([0.0, 0.0, -1.0], dtype=np.float64)
        err_rot = np.cross(cur_z, desired_z)

        jacp = np.zeros((3, self.model.nv), dtype=np.float64)
        jacr = np.zeros((3, self.model.nv), dtype=np.float64)
        mujoco.mj_jac(self.model, self.data, jacp, jacr, cur_pos, self.hand_body_id)

        J = np.vstack([jacp[:, :7], jacr[:, :7]])
        err = np.concatenate([err_pos * 1.8, err_rot * 1.1])

        damping = 0.05
        JJt = J @ J.T + (damping ** 2) * np.eye(6)
        J_pinv = J.T @ np.linalg.inv(JJt)

        q_cur = self.data.qpos[:7].copy()
        dq_task = J_pinv @ err
        null_proj = np.eye(7) - J_pinv @ J
        dq_null = null_proj @ ((HOME_QPOS - q_cur) * 0.14)

        max_dq = 0.055 if self.gripper_ctrl < 127.0 else 0.11
        q_next = q_cur + np.clip(dq_task + dq_null, -max_dq, max_dq)
        jnt_range = self.model.jnt_range[:7]
        return np.clip(q_next, jnt_range[:, 0], jnt_range[:, 1])

    def set_mirror_pose(
        self,
        hand_x: float,
        hand_y: float,
        hand_z: float,
        wrist_roll: float,
        pinch_closed: bool,
        palm_scale: Optional[float] = None,
    ) -> None:
        with self.lock:
            if not self.mirror_enabled or self.skill_queue or self.replay_frames is not None or self.recovery_in_progress:
                return
            nx = max(0.0, min(1.0, (hand_x - 0.14) / 0.72))
            ny = max(0.0, min(1.0, (hand_y - 0.14) / 0.72))
            if palm_scale is not None and palm_scale > 0.01:
                # Centered around comfortable hand distance (0.16) -> x=0.48m (right on the cube/barrier line!)
                nz = max(0.0, min(1.0, (palm_scale - 0.10) / 0.14))
            else:
                nz = 0.5

            world_x = 0.38 + nz * 0.20          # 0.38m .. 0.58m, default center 0.48m!
            world_y = (nx - 0.5) * 0.72         # -0.36m .. +0.36m
            world_z = 0.020 + (1.0 - ny) * 0.44 # 0.020m (table contact) .. 0.46m

            # Monocular depth assist: when hovering near an interactive object in Y/Z, gently pull X onto its plane
            near_name: Optional[str] = None
            near_dist = 999.0
            candidates: list[tuple[str, int]] = list(self.cube_body_ids.items())
            if self.barrier_body_id != -1:
                candidates.append(("barrier_block", self.barrier_body_id))
            if self.drawer_handle_id != -1:
                candidates.append(("drawer_handle", self.drawer_handle_id))
            if self.cloth_edge_id != -1:
                candidates.append(("cloth_edge", self.cloth_edge_id))

            for cname, cid in candidates:
                cpos = self.data.xpos[cid]
                dy = abs(world_y - float(cpos[1]))
                dx = abs(world_x - float(cpos[0]))
                if dy < 0.065 and dx < 0.11 and world_z < 0.14:
                    d = float(np.hypot(dx, dy))
                    if d < near_dist:
                        near_dist = d
                        near_name = cname
                        # Gently align X onto the object's depth plane so single-camera parallax never causes a 3cm miss
                        world_x = float(cpos[0]) * 0.75 + world_x * 0.25

            self.target_ee = np.array([world_x, world_y, world_z], dtype=np.float64)
            self.target_wrist_roll = float(max(-2.6, min(2.6, -0.7853 + wrist_roll * 1.1)))
            self.gripper_ctrl = 0.0 if pinch_closed else 255.0
            if near_name:
                self.status_text = (
                    f"Mirroring · Grasping {near_name}"
                    if pinch_closed
                    else f"Mirroring · Aligned with {near_name} (pinch to grab)"
                )
            else:
                self.status_text = "Mirroring hand (grasping)" if pinch_closed else "Mirroring hand (open)"

    def queue_skill(
        self,
        skill: str,
        target_object: str = "red_cube",
        custom_xyz: Optional[list[float]] = None,
        destination: Optional[str] = None,
        direction: Optional[str] = None,
        instruction: Optional[str] = None,
        is_recovery: bool = False,
        constraints: Optional[list[dict[str, Any]]] = None,
    ) -> str:
        with self.lock:
            self.replay_frames = None
            self.skill_queue.clear()
            self.active_constraints = list(constraints) if constraints else []
            self.skill_hold_counter = 0
            self.pending_recovery = None

            if not is_recovery and skill in (
                "pick_and_place",
                "pick_and_hold",
                "clean_all",
                "push_object",
                "fold_cloth",
                "open_drawer",
                "close_drawer",
                "store_in_drawer",
                "clear_obstacle",
                "clear_and_pick",
                "build_tower",
            ):
                self.memory.start_goal(
                    instruction=instruction or skill.replace("_", " "),
                    skill=skill,
                    target_object=target_object,
                    destination=destination or "target_bin",
                    max_attempts=self.max_recovery_attempts,
                )

            if skill == "reset":
                self._reset_unlocked()
                return "Reset workspace"

            if skill == "home":
                self.skill_queue.append({"pos": [0.42, 0.0, 0.44], "grip": 255.0, "hold": 15, "label": "Returning home"})
                return "Returning home"

            if skill == "raise_arm":
                self.skill_queue.append({"pos": [0.36, 0.0, 0.76], "grip": 255.0, "hold": 30, "label": "Raising arm"})
                return "Raising arm"

            if skill == "open_gripper":
                self.skill_queue.append({"pos": self._get_ee_pos().tolist(), "grip": 255.0, "hold": 12, "label": "Opening gripper"})
                return "Opened gripper"

            if skill == "close_gripper":
                self.skill_queue.append({"pos": self._get_ee_pos().tolist(), "grip": 0.0, "hold": 12, "label": "Closing gripper"})
                return "Closed gripper"

            if skill == "wave":
                self.skill_queue.extend([
                    {"pos": [0.38, -0.22, 0.72], "grip": 255.0, "hold": 10, "label": "Waving left"},
                    {"pos": [0.38, 0.22, 0.72], "grip": 255.0, "hold": 10, "label": "Waving right"},
                    {"pos": [0.38, -0.22, 0.72], "grip": 255.0, "hold": 10, "label": "Waving left"},
                    {"pos": [0.42, 0.0, 0.46], "grip": 255.0, "hold": 10, "label": "Done waving"},
                ])
                return "Waving hello"

            # --- TASK 2: CLOTH FOLDING ---
            if skill == "fold_cloth":
                if self.cloth_edge_id == -1 or self.cloth_base_id == -1:
                    self._load_scene("cloth_fold")
                edge = self.data.xpos[self.cloth_edge_id].copy()
                base = self.data.xpos[self.cloth_base_id].copy()
                # Red grasp tab sits -0.025 in Y relative to cloth_edge
                gx, gy = float(edge[0]), float(edge[1] - 0.025)
                tx, ty = float(base[0]), float(base[1] + 0.015)
                mid_y = (gy + ty) * 0.5
                self.skill_queue.extend([
                    {"pos": [gx, gy, 0.20], "grip": 255.0, "hold": 8, "label": "Approaching cloth edge"},
                    {"pos": [gx, gy, 0.024], "grip": 255.0, "hold": 12, "label": "Lowering to cloth tab"},
                    {"pos": [gx, gy, 0.024], "grip": 0.0, "hold": 20, "label": "Pinching fabric edge"},
                    {"pos": [gx, gy + 0.05, 0.16], "grip": 0.0, "hold": 10, "label": "Lifting fabric"},
                    {"pos": [gx, mid_y, 0.22], "grip": 0.0, "hold": 10, "label": "Arcing cloth over"},
                    {"pos": [tx, ty, 0.12], "grip": 0.0, "hold": 10, "label": "Folding cloth in half"},
                    {"pos": [tx, ty, 0.048], "grip": 0.0, "hold": 10, "label": "Laying hem down"},
                    {"pos": [tx, ty, 0.048], "grip": 255.0, "hold": 16, "label": "Releasing folded cloth"},
                    {"pos": [tx, ty, 0.26], "grip": 255.0, "hold": 8, "label": "Cloth fold complete"},
                ])
                return "Folding cloth in half"

            # --- TASK 3: ARTICULATED DRAWER ---
            if skill in ("open_drawer", "close_drawer", "store_in_drawer"):
                if self.drawer_handle_id == -1:
                    self._load_scene("drawer_store")
                hpos = self.data.xpos[self.drawer_handle_id].copy()
                hx, hy, hz = float(hpos[0]), float(hpos[1]), float(hpos[2])

                if skill == "open_drawer":
                    self.skill_queue.extend([
                        {"pos": [hx, hy, 0.20], "grip": 255.0, "hold": 8, "label": "Approaching drawer handle"},
                        {"pos": [hx, hy, hz], "grip": 255.0, "hold": 10, "label": "Aligning with handle"},
                        {"pos": [hx, hy, hz], "grip": 0.0, "hold": 18, "label": "Grasping drawer handle"},
                        {"pos": [hx, hy - 0.14, hz], "grip": 0.0, "hold": 16, "label": "Pulling drawer open"},
                        {"pos": [hx, hy - 0.14, hz], "grip": 255.0, "hold": 10, "label": "Releasing handle"},
                        {"pos": [hx, hy - 0.14, 0.24], "grip": 255.0, "hold": 8, "label": "Drawer opened"},
                    ])
                    return "Opening articulated drawer"

                if skill == "close_drawer":
                    self.skill_queue.extend([
                        {"pos": [hx, hy - 0.04, 0.20], "grip": 255.0, "hold": 8, "label": "Aligning to close drawer"},
                        {"pos": [hx, hy - 0.04, hz], "grip": 0.0, "hold": 10, "label": "Contacting drawer front"},
                        {"pos": [hx, hy + 0.15, hz], "grip": 0.0, "hold": 16, "label": "Pushing drawer shut"},
                        {"pos": [hx, hy + 0.15, 0.24], "grip": 255.0, "hold": 8, "label": "Drawer closed"},
                    ])
                    return "Closing drawer"

                # Full multi-step: Open Drawer -> Pick Gold Cube -> Drop Inside -> Close Drawer!
                cpos = self.data.xpos[self.cube_body_ids["gold_cube"]].copy()
                gx, gy = float(cpos[0]), float(cpos[1])
                open_hy = hy - 0.14
                drop_x, drop_y = hx, open_hy + 0.095
                self.skill_queue.extend([
                    {"pos": [hx, hy, 0.20], "grip": 255.0, "hold": 8, "label": "1. Approaching drawer handle"},
                    {"pos": [hx, hy, hz], "grip": 255.0, "hold": 10, "label": "1. Aligning with handle"},
                    {"pos": [hx, hy, hz], "grip": 0.0, "hold": 18, "label": "1. Grasping handle"},
                    {"pos": [hx, open_hy, hz], "grip": 0.0, "hold": 16, "label": "1. Pulling drawer open"},
                    {"pos": [hx, open_hy, hz], "grip": 255.0, "hold": 10, "label": "1. Releasing handle"},
                    {"pos": [hx, open_hy, 0.24], "grip": 255.0, "hold": 6, "label": "2. Moving to gold cube"},
                    {"pos": [gx, gy, 0.20], "grip": 255.0, "hold": 8, "label": "2. Approaching gold cube"},
                    {"pos": [gx, gy, 0.025], "grip": 255.0, "hold": 10, "label": "2. Descending to gold cube"},
                    {"pos": [gx, gy, 0.025], "grip": 0.0, "hold": 22, "label": "2. Grasping gold cube"},
                    {"pos": [gx, gy, 0.26], "grip": 0.0, "hold": 10, "label": "2. Lifting gold cube"},
                    {"pos": [drop_x, drop_y, 0.26], "grip": 0.0, "hold": 10, "label": "3. Carrying into drawer"},
                    {"pos": [drop_x, drop_y, 0.12], "grip": 0.0, "hold": 10, "label": "3. Lowering into drawer"},
                    {"pos": [drop_x, drop_y, 0.12], "grip": 255.0, "hold": 14, "label": "3. Dropping inside drawer"},
                    {"pos": [drop_x, drop_y, 0.26], "grip": 255.0, "hold": 8, "label": "4. Preparing to close"},
                    {"pos": [hx, open_hy - 0.05, 0.20], "grip": 0.0, "hold": 8, "label": "4. Aligning behind handle"},
                    {"pos": [hx, open_hy - 0.05, hz], "grip": 0.0, "hold": 10, "label": "4. Lowering behind handle"},
                    {"pos": [hx, hy + 0.02, hz], "grip": 0.0, "hold": 16, "label": "4. Pushing drawer closed"},
                    {"pos": [hx, hy, 0.28], "grip": 255.0, "hold": 8, "label": "Stored in drawer!"},
                ])
                return "Opening drawer, storing gold cube, and closing drawer"

            # --- TASK 4: OBSTACLE CLEARING ---
            if skill in ("clear_obstacle", "clear_and_pick"):
                if self.barrier_body_id == -1:
                    self._load_scene("obstacle_clear")
                bpos = self.data.xpos[self.barrier_body_id].copy()
                ox, oy = float(bpos[0]), float(bpos[1])
                self.skill_queue.extend([
                    {"pos": [ox, oy, 0.24], "grip": 255.0, "hold": 8, "label": "Approaching barrier"},
                    {"pos": [ox, oy, 0.06], "grip": 255.0, "hold": 10, "label": "Lowering onto barrier"},
                    {"pos": [ox, oy, 0.06], "grip": 0.0, "hold": 22, "label": "Grasping barrier"},
                    {"pos": [ox, oy, 0.28], "grip": 0.0, "hold": 10, "label": "Lifting barrier"},
                    {"pos": [0.30, -0.32, 0.28], "grip": 0.0, "hold": 10, "label": "Moving barrier aside"},
                    {"pos": [0.30, -0.32, 0.08], "grip": 0.0, "hold": 10, "label": "Setting barrier down"},
                    {"pos": [0.30, -0.32, 0.08], "grip": 255.0, "hold": 14, "label": "Barrier cleared"},
                    {"pos": [0.30, -0.32, 0.26], "grip": 255.0, "hold": 6, "label": "Path clear"},
                ])
                if skill == "clear_and_pick" and "red_cube" in self.cube_body_ids:
                    cpos = self.data.xpos[self.cube_body_ids["red_cube"]].copy()
                    bin_p = self.data.xpos[self.bin_body_id].copy()
                    px, py = float(cpos[0]), float(cpos[1])
                    bx, by = float(bin_p[0]), float(bin_p[1])
                    self.skill_queue.extend([
                        {"pos": [px, py, 0.22], "grip": 255.0, "hold": 8, "label": "Approaching red cube"},
                        {"pos": [px, py, 0.025], "grip": 255.0, "hold": 10, "label": "Descending to red cube"},
                        {"pos": [px, py, 0.025], "grip": 0.0, "hold": 22, "label": "Grasping red cube"},
                        {"pos": [px, py, 0.28], "grip": 0.0, "hold": 10, "phase": "lift", "obj": "red_cube", "label": "Lifting red cube"},
                        {"pos": [bx, by, 0.28], "grip": 0.0, "hold": 10, "phase": "transport", "obj": "red_cube", "label": "Delivering to bin"},
                        {"pos": [bx, by, 0.14], "grip": 0.0, "hold": 10, "label": "Placing in bin"},
                        {"pos": [bx, by, 0.14], "grip": 255.0, "hold": 14, "label": "Releasing red cube"},
                        {"pos": [bx, by, 0.28], "grip": 255.0, "hold": 8, "label": "Obstacle cleared & cube delivered"},
                    ])
                return "Clearing barrier and delivering red cube"

            # --- TASK 5: 3-BLOCK TOWER ---
            if skill == "build_tower":
                if "red_cube" not in self.cube_body_ids or "blue_cube" not in self.cube_body_ids or "gold_cube" not in self.cube_body_ids:
                    self._load_scene("tower_build")
                base = self.data.xpos[self.cube_body_ids["red_cube"]].copy()
                blue = self.data.xpos[self.cube_body_ids["blue_cube"]].copy()
                gold = self.data.xpos[self.cube_body_ids["gold_cube"]].copy()
                tx, ty = float(base[0]), float(base[1])
                self.skill_queue.extend([
                    # Stack blue on red
                    {"pos": [float(blue[0]), float(blue[1]), 0.22], "grip": 255.0, "hold": 8, "label": "1. Approaching blue cube"},
                    {"pos": [float(blue[0]), float(blue[1]), 0.025], "grip": 255.0, "hold": 10, "label": "1. Lowering to blue cube"},
                    {"pos": [float(blue[0]), float(blue[1]), 0.025], "grip": 0.0, "hold": 22, "label": "1. Grasping blue cube"},
                    {"pos": [float(blue[0]), float(blue[1]), 0.24], "grip": 0.0, "hold": 8, "label": "1. Lifting blue cube"},
                    {"pos": [tx, ty, 0.24], "grip": 0.0, "hold": 10, "label": "1. Aligning over red base"},
                    {"pos": [tx, ty, 0.078], "grip": 0.0, "hold": 12, "label": "1. Placing blue on red"},
                    {"pos": [tx, ty, 0.078], "grip": 255.0, "hold": 16, "label": "1. Releasing tier 2"},
                    {"pos": [tx, ty, 0.24], "grip": 255.0, "hold": 8, "label": "2. Moving to gold cube"},
                    # Stack gold on blue
                    {"pos": [float(gold[0]), float(gold[1]), 0.22], "grip": 255.0, "hold": 8, "label": "2. Approaching gold cube"},
                    {"pos": [float(gold[0]), float(gold[1]), 0.025], "grip": 255.0, "hold": 10, "label": "2. Lowering to gold cube"},
                    {"pos": [float(gold[0]), float(gold[1]), 0.025], "grip": 0.0, "hold": 22, "label": "2. Grasping gold cube"},
                    {"pos": [float(gold[0]), float(gold[1]), 0.28], "grip": 0.0, "hold": 8, "label": "2. Lifting gold cube"},
                    {"pos": [tx, ty, 0.28], "grip": 0.0, "hold": 10, "label": "2. Aligning capstone"},
                    {"pos": [tx, ty, 0.128], "grip": 0.0, "hold": 12, "label": "2. Placing gold on top"},
                    {"pos": [tx, ty, 0.128], "grip": 255.0, "hold": 16, "label": "2. Releasing capstone"},
                    {"pos": [tx, ty, 0.30], "grip": 255.0, "hold": 8, "label": "3-block tower built!"},
                ])
                return "Building 3-block tower (red -> blue -> gold)"

            # --- CLEAN ALL / PUSH / MOVE RELATIVE / PICK & PLACE ---
            if skill == "move_relative":
                cur = self._get_ee_pos().copy()
                step = 0.14
                d = (direction or "up").lower()
                if d == "left":
                    cur[1] += step
                elif d == "right":
                    cur[1] -= step
                elif d == "up":
                    cur[2] += step
                elif d == "down":
                    cur[2] -= step
                elif d == "forward":
                    cur[0] += step
                elif d == "back":
                    cur[0] -= step
                target = [float(np.clip(cur[0], 0.24, 0.66)), float(np.clip(cur[1], -0.40, 0.40)), float(np.clip(cur[2], 0.06, 0.78))]
                self.skill_queue.append({"pos": target, "grip": self.gripper_ctrl, "hold": 12, "label": f"Moving {d}"})
                return f"Moving arm {d}"

            if skill == "clean_all" and self.bin_body_id != -1:
                bin_pos = self.data.xpos[self.bin_body_id].copy()
                bx, by = float(bin_pos[0]), float(bin_pos[1])
                for cname in self.cube_body_ids:
                    cpos = self.data.xpos[self.cube_body_ids[cname]].copy()
                    px, py = float(np.clip(cpos[0], 0.25, 0.64)), float(np.clip(cpos[1], -0.38, 0.38))
                    self.skill_queue.extend([
                        {"pos": [px, py, 0.22], "grip": 255.0, "hold": 8, "label": f"Approaching {cname}"},
                        {"pos": [px, py, 0.025], "grip": 255.0, "hold": 12, "label": f"Lowering to {cname}"},
                        {"pos": [px, py, 0.025], "grip": 0.0, "hold": 22, "label": f"Grasping {cname}"},
                        {"pos": [px, py, 0.28], "grip": 0.0, "hold": 8, "label": f"Lifting {cname}"},
                        {"pos": [bx, by, 0.28], "grip": 0.0, "hold": 8, "label": f"Moving {cname} to bin"},
                        {"pos": [bx, by, 0.14], "grip": 0.0, "hold": 8, "label": f"Placing {cname}"},
                        {"pos": [bx, by, 0.14], "grip": 255.0, "hold": 14, "label": f"Releasing {cname}"},
                        {"pos": [bx, by, 0.28], "grip": 255.0, "hold": 6, "label": f"Cleared {cname}"},
                    ])
                return "Cleaning all cubes into bin"

            if skill == "pick_and_hold":
                if not self.cube_body_ids:
                    self._load_scene("cube_sort")
                cube_key = target_object if target_object in self.cube_body_ids else next(iter(self.cube_body_ids))
                cube_pos = self.data.xpos[self.cube_body_ids[cube_key]].copy()
                px, py = float(np.clip(cube_pos[0], 0.25, 0.64)), float(np.clip(cube_pos[1], -0.38, 0.38))
                hold_z = (
                    float(np.clip(custom_xyz[2], 0.16, 0.52))
                    if custom_xyz and len(custom_xyz) == 3
                    else 0.30
                )
                hold_x = float(np.clip(custom_xyz[0], 0.25, 0.64)) if custom_xyz and len(custom_xyz) == 3 else px
                hold_y = float(np.clip(custom_xyz[1], -0.36, 0.36)) if custom_xyz and len(custom_xyz) == 3 else py
                self.skill_queue.extend([
                    {"pos": [px, py, 0.22], "grip": 255.0, "hold": 10, "phase": "approach", "obj": cube_key, "label": f"Approaching {cube_key}"},
                    {"pos": [px, py, 0.025], "grip": 255.0, "hold": 12, "phase": "descend", "obj": cube_key, "label": f"Descending onto {cube_key}"},
                    {"pos": [px, py, 0.025], "grip": 0.0, "hold": 24, "phase": "grasp", "obj": cube_key, "label": f"Grasping {cube_key}"},
                    {"pos": [hold_x, hold_y, hold_z], "grip": 0.0, "hold": 16, "phase": "lift", "obj": cube_key, "label": f"Holding {cube_key} mid-air"},
                ])
                return f"Picking up and holding {cube_key} mid-air"

            # Default: pick_and_place
            if not self.cube_body_ids:
                self._load_scene("cube_sort")
            cube_key = target_object if target_object in self.cube_body_ids else next(iter(self.cube_body_ids))
            cube_pos = self.data.xpos[self.cube_body_ids[cube_key]].copy()
            px, py = float(np.clip(cube_pos[0], 0.25, 0.64)), float(np.clip(cube_pos[1], -0.38, 0.38))

            dest_label = "target bin"
            if destination and destination in self.cube_body_ids and destination != cube_key:
                other = self.data.xpos[self.cube_body_ids[destination]].copy()
                bx, by, bz = float(np.clip(other[0], 0.25, 0.64)), float(np.clip(other[1], -0.38, 0.38)), float(other[2] + 0.056)
                dest_label = f"top of {destination}"
            elif custom_xyz and len(custom_xyz) == 3:
                bx, by, bz = float(np.clip(custom_xyz[0], 0.25, 0.64)), float(np.clip(custom_xyz[1], -0.38, 0.38)), float(np.clip(custom_xyz[2], 0.08, 0.55))
                dest_label = f"({bx:.2f}, {by:.2f})"
            elif self.bin_body_id != -1:
                bin_pos = self.data.xpos[self.bin_body_id].copy()
                bx, by, bz = float(bin_pos[0]), float(bin_pos[1]), 0.14
            else:
                bx, by, bz = 0.48, 0.24, 0.12

            self.skill_queue.extend([
                {"pos": [px, py, 0.22], "grip": 255.0, "hold": 10, "phase": "approach", "obj": cube_key, "label": f"Approaching {cube_key}"},
                {"pos": [px, py, 0.025], "grip": 255.0, "hold": 12, "phase": "descend", "obj": cube_key, "label": f"Descending onto {cube_key}"},
                {"pos": [px, py, 0.025], "grip": 0.0, "hold": 24, "phase": "grasp", "obj": cube_key, "label": f"Grasping {cube_key}"},
                {"pos": [px, py, 0.28], "grip": 0.0, "hold": 10, "phase": "lift", "obj": cube_key, "label": f"Lifting {cube_key}"},
                {"pos": [bx, by, 0.28], "grip": 0.0, "hold": 10, "phase": "transport", "obj": cube_key, "label": f"Transporting to {dest_label}"},
                {"pos": [bx, by, bz], "grip": 0.0, "hold": 10, "phase": "place", "obj": cube_key, "label": f"Lowering onto {dest_label}"},
                {"pos": [bx, by, bz], "grip": 255.0, "hold": 18, "phase": "release", "obj": cube_key, "label": f"Releasing on {dest_label}"},
                {"pos": [bx, by, 0.30], "grip": 255.0, "hold": 8, "phase": "retreat", "obj": cube_key, "label": "Verifying task"},
            ])
            return f"Picking up {cube_key} and placing on {dest_label}"

    def _resolve_entity_pos(self, ref: Any) -> Optional[np.ndarray]:
        if isinstance(ref, (list, tuple)) and len(ref) >= 2:
            z = float(ref[2]) if len(ref) >= 3 else 0.0
            return np.array([float(ref[0]), float(ref[1]), z], dtype=np.float64)
        if not isinstance(ref, str):
            return None
        if ref in self.cube_body_ids:
            return self.data.xpos[self.cube_body_ids[ref]].copy()
        if ref == "target_bin" and self.bin_body_id != -1:
            return self.data.xpos[self.bin_body_id].copy()
        if ref == "barrier_block" and self.barrier_body_id != -1:
            return self.data.xpos[self.barrier_body_id].copy()
        if ref == "cloth_edge" and self.cloth_edge_id != -1:
            return self.data.xpos[self.cloth_edge_id].copy()
        if ref == "cloth_base" and self.cloth_base_id != -1:
            return self.data.xpos[self.cloth_base_id].copy()
        if ref == "drawer_handle" and self.drawer_handle_id != -1:
            return self.data.xpos[self.drawer_handle_id].copy()
        if ref == "ee":
            return self._get_ee_pos().copy()
        return None

    def _evaluate_runtime_constraints(self) -> tuple[bool, str]:
        """Evaluates Gemini/Gemma's runtime declarative constraints directly against live MuJoCo physics (zero eval())."""
        passed: list[str] = []
        for c in self.active_constraints:
            op = str(c.get("op") or "").lower()
            obj_name = c.get("object")
            if op == "gripper_state":
                want = str(c.get("value", "closed")).lower()
                is_closed = self.gripper_ctrl < 127.0
                if want == "closed" and not is_closed:
                    return False, "Constraint failed: gripper was released (expected closed)"
                if want == "open" and is_closed:
                    return False, "Constraint failed: gripper still closed (expected open)"
                passed.append(f"gripper={want}")
            elif op == "z_above":
                pos = self._resolve_entity_pos(obj_name)
                thresh = float(c.get("value", 0.12))
                if pos is None or float(pos[2]) <= thresh:
                    z_val = float(pos[2]) if pos is not None else 0.0
                    return False, f"Constraint failed: {obj_name} z={z_val:.2f}m <= {thresh:.2f}m"
                passed.append(f"{obj_name}.z>{thresh:.2f}")
            elif op == "z_below":
                pos = self._resolve_entity_pos(obj_name)
                thresh = float(c.get("value", 0.08))
                if pos is None or float(pos[2]) >= thresh:
                    z_val = float(pos[2]) if pos is not None else 0.0
                    return False, f"Constraint failed: {obj_name} z={z_val:.2f}m >= {thresh:.2f}m"
                passed.append(f"{obj_name}.z<{thresh:.2f}")
            elif op == "xy_near":
                p1 = self._resolve_entity_pos(obj_name)
                p2 = self._resolve_entity_pos(c.get("target"))
                tol = float(c.get("tol", 0.12))
                if p1 is None or p2 is None:
                    return False, f"Constraint failed: unknown entity in xy_near({obj_name}, {c.get('target')})"
                dist = float(np.linalg.norm(p1[:2] - p2[:2]))
                if dist > tol:
                    return False, f"Constraint failed: {obj_name} is {dist:.2f}m from {c.get('target')} (max {tol:.2f}m)"
                passed.append(f"near({obj_name},{c.get('target')})")
            elif op == "xy_far":
                p1 = self._resolve_entity_pos(obj_name)
                p2 = self._resolve_entity_pos(c.get("target"))
                tol = float(c.get("tol", 0.14))
                if p1 is None or p2 is None:
                    return False, f"Constraint failed: unknown entity in xy_far({obj_name}, {c.get('target')})"
                dist = float(np.linalg.norm(p1[:2] - p2[:2]))
                if dist < tol:
                    return False, f"Constraint failed: {obj_name} is only {dist:.2f}m from {c.get('target')} (min {tol:.2f}m)"
                passed.append(f"far({obj_name},{c.get('target')})")
            elif op == "ee_near":
                ee = self._get_ee_pos()
                p2 = self._resolve_entity_pos(c.get("target"))
                tol = float(c.get("tol", 0.08))
                if p2 is None:
                    return False, f"Constraint failed: unknown target {c.get('target')}"
                dist = float(np.linalg.norm(ee - p2))
                if dist > tol:
                    return False, f"Constraint failed: gripper is {dist:.2f}m from {c.get('target')} (max {tol:.2f}m)"
                passed.append(f"ee_near({c.get('target')})")
            elif op == "drawer_open" and self.drawer_joint_id != -1:
                q_adr = self.model.jnt_qposadr[self.drawer_joint_id]
                val = float(self.data.qpos[q_adr])
                min_s = float(c.get("value", 0.08))
                if val < min_s:
                    return False, f"Constraint failed: drawer slide={val:.2f}m < {min_s:.2f}m"
                passed.append("drawer_open")
            elif op == "drawer_closed" and self.drawer_joint_id != -1:
                q_adr = self.model.jnt_qposadr[self.drawer_joint_id]
                val = float(self.data.qpos[q_adr])
                max_s = float(c.get("value", 0.05))
                if val > max_s:
                    return False, f"Constraint failed: drawer slide={val:.2f}m > {max_s:.2f}m"
                passed.append("drawer_closed")
        return True, f"Verified {len(passed)} runtime constraint(s): {', '.join(passed)}"

    def _verify_goal_success(self) -> tuple[bool, str]:
        if self.active_constraints:
            return self._evaluate_runtime_constraints()

        goal = self.memory.active_goal
        if not goal:
            return True, "Completed"
        sk = goal.get("skill")

        if sk == "pick_and_hold":
            cube_key = goal.get("target_object") or "red_cube"
            if cube_key in self.cube_body_ids:
                cpos = self.data.xpos[self.cube_body_ids[cube_key]]
                ok = float(cpos[2]) > 0.14 and self.gripper_ctrl < 127.0
                return (
                    ok,
                    f"Holding {cube_key} mid-air (z={cpos[2]:.2f}m)"
                    if ok
                    else f"{cube_key} was not held aloft (z={cpos[2]:.2f}m)",
                )
            return True, "Holding object"

        if sk == "fold_cloth" and self.cloth_base_id != -1 and self.cloth_edge_id != -1:
            dist = float(np.linalg.norm(self.data.xpos[self.cloth_edge_id][:2] - self.data.xpos[self.cloth_base_id][:2]))
            ok = dist < 0.16
            return ok, f"Cloth folded cleanly (edge-to-base={dist:.2f}m)" if ok else f"Cloth did not fold fully (dist={dist:.2f}m)"

        if sk == "open_drawer" and self.drawer_joint_id != -1:
            q_adr = self.model.jnt_qposadr[self.drawer_joint_id]
            opened = float(self.data.qpos[q_adr])
            ok = opened > 0.08
            return ok, f"Drawer opened ({opened*100:.1f}cm)" if ok else "Drawer barely moved"

        if sk == "pick_and_place" and self.bin_body_id != -1:
            obj_name = goal.get("target_object", "red_cube")
            dest_name = goal.get("destination", "target_bin")
            if obj_name in self.cube_body_ids:
                cpos = self.data.xpos[self.cube_body_ids[obj_name]]
                if dest_name in self.cube_body_ids and dest_name != obj_name:
                    opos = self.data.xpos[self.cube_body_ids[dest_name]]
                    dist_xy = float(np.hypot(cpos[0] - opos[0], cpos[1] - opos[1]))
                    ok = dist_xy < 0.065 and cpos[2] > opos[2] + 0.02
                    return ok, f"{obj_name} stacked on {dest_name}" if ok else f"{obj_name} missed stack"
                bpos = self.data.xpos[self.bin_body_id]
                dist_xy = float(np.hypot(cpos[0] - bpos[0], cpos[1] - bpos[1]))
                ok = dist_xy < 0.105 and cpos[2] >= 0.024
                return ok, f"{obj_name} verified inside bin" if ok else f"{obj_name} outside bin (dist={dist_xy:.2f}m)"

        return True, "Task complete"

    def inject_sabotage(self, kind: str) -> str:
        with self.lock:
            self.last_sabotage = kind
            if kind == "reset":
                self._reset_unlocked()
                return "Scene reset"

            if not self.cube_body_ids:
                self._reset_unlocked()
                return "Scene reset"

            target_cube = (
                self.memory.active_goal["target_object"]
                if self.memory.active_goal and self.memory.active_goal.get("target_object") in self.cube_body_ids
                else next(iter(self.cube_body_ids))
            )
            jnt_id = mujoco.mj_name2id(self.model, mujoco.mjtObj.mjOBJ_JOINT, f"{target_cube}_joint")
            if jnt_id == -1:
                return "No movable target in this task"
            qvel_adr = self.model.jnt_dofadr[jnt_id]

            if kind == "slip_grasp":
                self.gripper_ctrl = 255.0
                self.data.ctrl[7] = 255.0
                self.data.qpos[7:9] = [0.04, 0.04]
                self.data.qvel[7:9] = [0.0, 0.0]
                mujoco.mj_forward(self.model, self.data)
                self.data.qvel[qvel_adr : qvel_adr + 3] = [0.08, -0.14, 0.04]
                self.skill_queue.clear()
                reason = f"Grasp slipped on {target_cube} mid-carry"
                if self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                    self.memory.record_failure(reason)
                    if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                        self.pending_recovery = {"reason": reason, "goal": dict(self.memory.active_goal)}
                self.status_text = f"Slip detected — recovering..."
                return reason

            if kind == "knock_cube":
                self.data.qvel[qvel_adr : qvel_adr + 3] = [-0.18, -0.24, 0.10]
                self.skill_queue.clear()
                reason = f"{target_cube} was knocked across the table"
                if self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                    self.memory.record_failure(reason)
                    if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                        self.pending_recovery = {"reason": reason, "goal": dict(self.memory.active_goal)}
                self.status_text = f"Object knocked — recovering..."
                return reason

            return "OK"

    def queue_waypoint_plan(
        self,
        waypoints: list[dict[str, Any]],
        instruction: str,
        target_object: str = "red_cube",
        destination: str = "target_bin",
        skill_name: str = "gemma_student",
        constraints: Optional[list[dict[str, Any]]] = None,
    ) -> str:
        """Executes a validated list of 3D waypoints + optional runtime declarative constraints."""
        with self.lock:
            self.replay_frames = None
            self.skill_queue.clear()
            self.active_constraints = list(constraints) if constraints else []
            self.skill_hold_counter = 0
            self.pending_recovery = None

            self.memory.start_goal(
                instruction=instruction,
                skill=skill_name,
                target_object=target_object,
                destination=destination,
                max_attempts=self.max_recovery_attempts,
            )

            for i, wp in enumerate(waypoints):
                if isinstance(wp, dict):
                    raw_xyz = wp.get("xyz") or wp.get("pos") or [0.42, 0.0, 0.35]
                    grip_str = str(wp.get("gripper", "open")).lower()
                    hold = max(1, min(25, int(wp.get("hold", 4))))
                    label = str(wp.get("label") or f"Step {i + 1}/{len(waypoints)}")
                    phase = str(wp.get("phase") or "gemma")
                elif isinstance(wp, (list, tuple)) and len(wp) >= 3:
                    raw_xyz = wp[:3]
                    grip_str = str(wp[3]).lower() if len(wp) >= 4 else "open"
                    hold = 6
                    label = f"Step {i + 1}/{len(waypoints)}"
                    phase = "custom"
                else:
                    continue

                if not isinstance(raw_xyz, (list, tuple)) or len(raw_xyz) < 3:
                    continue
                x = max(0.24, min(0.72, float(raw_xyz[0])))
                y = max(-0.36, min(0.36, float(raw_xyz[1])))
                z = max(0.018, min(0.65, float(raw_xyz[2])))
                grip = 0.0 if grip_str in ("closed", "close", "grasp", "0", "false") else 255.0
                self.skill_queue.append({
                    "pos": [x, y, z],
                    "grip": grip,
                    "hold": hold,
                    "label": label,
                    "phase": phase,
                    "obj": target_object,
                })

            self.status_text = f"Gemma Student executing {len(self.skill_queue)} waypoints"
            return self.status_text

    def get_episode_keyframes(self, episode_id: str) -> Optional[dict[str, Any]]:
        """Extracts compact keyframes (start, gripper transitions, end) from a recorded episode for Gemini distillation."""
        path = EPISODE_DIR / f"{episode_id}.jsonl"
        if not path.exists():
            return None
        lines = [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip()]
        if not lines:
            return None
        frames = [json.loads(ln) for ln in lines]
        keyframes: list[dict[str, Any]] = []
        last_grip: Optional[bool] = None
        stride = max(1, len(frames) // 10)
        for idx, fr in enumerate(frames):
            grip_closed = float(fr["action"]["gripper_ctrl"]) < 127.0
            is_edge = idx == 0 or idx == len(frames) - 1
            grip_changed = last_grip is not None and grip_closed != last_grip
            if is_edge or grip_changed or (idx % stride == 0):
                keyframes.append({
                    "t": fr["timestamp"],
                    "ee_pos": fr["observation"]["ee_pos"],
                    "gripper": "closed" if grip_closed else "open",
                    "objects": fr["observation"]["objects"],
                })
            last_grip = grip_closed

        return {
            "episode_id": episode_id,
            "task_id": frames[0].get("task", self.task_id),
            "instruction": frames[0].get("language_instruction", ""),
            "frame_count": len(frames),
            "duration_sec": frames[-1]["timestamp"],
            "keyframes": keyframes[:16],
        }

    def start_recording(self, instruction: str = "Modular Robotics demonstration") -> None:
        with self.lock:
            self.is_recording = True
            self.record_start_time = time.time()
            self.record_instruction = instruction
            self.current_frames = []
            self.status_text = f"Recording: {instruction}"

    def stop_recording(self) -> Optional[dict[str, Any]]:
        with self.lock:
            self.is_recording = False
            if len(self.current_frames) < 4:
                self.status_text = "Recording too short"
                return None

            ep_id = f"gemma-{self.task_id}-{int(time.time())}"
            duration_s = round(time.time() - self.record_start_time, 2)
            deltas = []
            for i in range(1, len(self.current_frames)):
                a0 = np.array(self.current_frames[i - 1]["action"]["joint_target"])
                a1 = np.array(self.current_frames[i]["action"]["joint_target"])
                deltas.append(float(np.linalg.norm(a1 - a0)))
            smoothness = round(max(0.0, 100.0 - float(np.mean(deltas)) * 120.0), 1) if deltas else 100.0

            meta = {
                "id": ep_id,
                "task": self.task_id,
                "robot": "franka_emika_panda_7dof",
                "format": "lerobot_jsonl_v1",
                "instruction": self.record_instruction,
                "durationSec": duration_s,
                "frameCount": len(self.current_frames),
                "smoothnessScore": smoothness,
                "createdAt": int(time.time() * 1000),
            }
            out_path = EPISODE_DIR / f"{ep_id}.jsonl"
            with out_path.open("w", encoding="utf-8") as f:
                for frame in self.current_frames:
                    f.write(json.dumps(frame) + "\n")

            self.episodes.insert(0, meta)
            self.current_frames = []
            self.status_text = f"Saved {meta['frameCount']}-step dataset"
            return meta

    def start_replay(self, episode_id: str) -> bool:
        path = EPISODE_DIR / f"{episode_id}.jsonl"
        if not path.exists():
            return False
        frames = [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]
        if not frames:
            return False
        with self.lock:
            self.skill_queue.clear()
            self.replay_frames = frames
            self.replay_index = 0
            self.status_text = f"Replaying {episode_id}"
        return True

    def get_episode_jsonl(self, episode_id: str) -> Optional[str]:
        safe_id = "".join(c for c in episode_id if c.isalnum() or c in ("-", "_"))
        path = EPISODE_DIR / f"{safe_id}.jsonl"
        return path.read_text(encoding="utf-8") if path.exists() else None

    def randomize_cube_pose(self, cube_name: str, x: float, y: float) -> None:
        """Moves a freejoint cube to a specific unseen (x, y) tabletop coordinate for generalization benchmarking."""
        with self.lock:
            if cube_name not in self.cube_body_ids:
                return
            bid = self.cube_body_ids[cube_name]
            jnt_id = int(self.model.body_jntadr[bid])
            qpos_adr = int(self.model.jnt_qposadr[jnt_id])
            qvel_adr = int(self.model.jnt_dofadr[jnt_id])
            self.data.qpos[qpos_adr : qpos_adr + 3] = [float(x), float(y), 0.0225]
            self.data.qpos[qpos_adr + 3 : qpos_adr + 7] = [1.0, 0.0, 0.0, 0.0]
            self.data.qvel[qvel_adr : qvel_adr + 6] = 0.0
            mujoco.mj_forward(self.model, self.data)

    def step_physics_only(self) -> dict[str, Any]:
        """Advances 16 physics substeps WITHOUT rendering EGL frames (30x faster for headless generalization benchmarks)."""
        with self.lock:
            if self.skill_queue:
                wp = self.skill_queue[0]
                self.target_ee = np.array(wp["pos"], dtype=np.float64)
                self.gripper_ctrl = float(wp["grip"])
                self.status_text = wp["label"]
                ee_now = self._get_ee_pos()

                if wp.get("phase") in ("lift", "transport") and wp.get("obj") in self.cube_body_ids:
                    cpos = self.data.xpos[self.cube_body_ids[wp["obj"]]]
                    if ee_now[2] > 0.13 and (float(np.linalg.norm(ee_now - cpos)) > 0.12 or cpos[2] < 0.036):
                        reason = f"{wp['obj']} slipped during {wp['phase']}"
                        self.skill_queue.clear()
                        self.gripper_ctrl = 255.0
                        if self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                            self.memory.record_failure(reason)
                            if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                                self.pending_recovery = {"reason": reason, "goal": dict(self.memory.active_goal)}

                if self.skill_queue and float(np.linalg.norm(ee_now - self.target_ee)) < 0.032:
                    self.skill_hold_counter += 1
                    if self.skill_hold_counter >= wp["hold"]:
                        self.skill_queue.pop(0)
                        self.skill_hold_counter = 0
                        if not self.skill_queue and self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                            ok, note = self._verify_goal_success()
                            if ok:
                                self.memory.mark_succeeded(note)
                                self.status_text = f"Done — {note}"
                            else:
                                self.memory.record_failure(note)
                                if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                                    self.pending_recovery = {"reason": note, "goal": dict(self.memory.active_goal)}
                                self.status_text = f"Failed — {note}"

            q_target = self._solve_dls_ik_step(self.target_ee, self.target_wrist_roll)
            self.data.ctrl[:7] = q_target
            self.data.ctrl[7] = self.gripper_ctrl

            for _ in range(16):
                mujoco.mj_step(self.model, self.data)

            ee_pos = self._get_ee_pos()
            objects_state: dict[str, list[float]] = {
                name: [round(float(v), 3) for v in self.data.xpos[bid]]
                for name, bid in self.cube_body_ids.items()
            }
            bin_pos = (
                [round(float(v), 3) for v in self.data.xpos[self.bin_body_id]]
                if self.bin_body_id != -1
                else [0.0, 0.0, 0.0]
            )
            return {
                "taskId": self.task_id,
                "eePos": [round(float(v), 3) for v in ee_pos],
                "objects": objects_state,
                "binPos": bin_pos,
                "gripperOpen": self.gripper_ctrl > 127.0,
                "status": self.status_text,
            }

    def step_and_render(self) -> tuple[bytes, dict[str, Any]]:
        with self.lock:
            if self.replay_frames is not None:
                if self.replay_index < len(self.replay_frames):
                    fr = self.replay_frames[self.replay_index]
                    self.data.ctrl[:7] = fr["action"]["joint_target"]
                    self.data.ctrl[7] = fr["action"]["gripper_ctrl"]
                    self.replay_index += 1
                else:
                    self.replay_frames = None
                    self.status_text = "Replay finished"
            else:
                if self.skill_queue:
                    wp = self.skill_queue[0]
                    self.target_ee = np.array(wp["pos"], dtype=np.float64)
                    self.gripper_ctrl = float(wp["grip"])
                    self.status_text = wp["label"]
                    ee_now = self._get_ee_pos()

                    if wp.get("phase") in ("lift", "transport") and wp.get("obj") in self.cube_body_ids:
                        cpos = self.data.xpos[self.cube_body_ids[wp["obj"]]]
                        if ee_now[2] > 0.13 and (float(np.linalg.norm(ee_now - cpos)) > 0.12 or cpos[2] < 0.036):
                            reason = f"{wp['obj']} slipped during {wp['phase']}"
                            self.skill_queue.clear()
                            self.gripper_ctrl = 255.0
                            if self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                                self.memory.record_failure(reason)
                                if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                                    self.pending_recovery = {"reason": reason, "goal": dict(self.memory.active_goal)}
                            self.status_text = f"Slip detected — recovering..."

                    if self.skill_queue and float(np.linalg.norm(ee_now - self.target_ee)) < 0.032:
                        self.skill_hold_counter += 1
                        if self.skill_hold_counter >= wp["hold"]:
                            self.skill_queue.pop(0)
                            self.skill_hold_counter = 0
                            if not self.skill_queue and self.memory.active_goal and self.memory.active_goal["status"] == "executing":
                                ok, note = self._verify_goal_success()
                                if ok:
                                    self.memory.mark_succeeded(note)
                                    self.status_text = f"Done — {note}"
                                else:
                                    self.memory.record_failure(note)
                                    if self.auto_recovery_enabled and self.memory.active_goal["status"] == "recovering":
                                        self.pending_recovery = {"reason": note, "goal": dict(self.memory.active_goal)}
                                    self.status_text = f"Recovering — {note}"

                q_target = self._solve_dls_ik_step(self.target_ee, self.target_wrist_roll)
                self.data.ctrl[:7] = q_target
                self.data.ctrl[7] = self.gripper_ctrl

            for _ in range(16):
                mujoco.mj_step(self.model, self.data)

            ee_pos = self._get_ee_pos()
            self.prediction_error = float(np.linalg.norm(ee_pos - self.target_ee))

            objects_state: dict[str, list[float]] = {
                name: [round(float(v), 3) for v in self.data.xpos[bid]]
                for name, bid in self.cube_body_ids.items()
            }
            if self.cloth_edge_id != -1:
                objects_state["cloth_edge"] = [round(float(v), 3) for v in self.data.xpos[self.cloth_edge_id]]
            if self.drawer_handle_id != -1:
                objects_state["drawer_handle"] = [round(float(v), 3) for v in self.data.xpos[self.drawer_handle_id]]
            if self.barrier_body_id != -1:
                objects_state["barrier_block"] = [round(float(v), 3) for v in self.data.xpos[self.barrier_body_id]]

            bin_pos = (
                [round(float(v), 3) for v in self.data.xpos[self.bin_body_id]]
                if self.bin_body_id != -1
                else [0.0, 0.0, 0.0]
            )

            if self.is_recording:
                self.current_frames.append({
                    "timestamp": round(time.time() - self.record_start_time, 3),
                    "task": self.task_id,
                    "language_instruction": self.record_instruction,
                    "observation": {
                        "qpos": [round(float(v), 4) for v in self.data.qpos[:7]],
                        "qvel": [round(float(v), 4) for v in self.data.qvel[:7]],
                        "gripper_width": round(float(self.data.qpos[7] + self.data.qpos[8]), 4),
                        "ee_pos": [round(float(v), 4) for v in ee_pos],
                        "ee_quat": [round(float(v), 4) for v in self.data.xquat[self.hand_body_id]],
                        "objects": objects_state,
                        "contacts": int(self.data.ncon),
                    },
                    "action": {
                        "joint_target": [round(float(v), 4) for v in self.data.ctrl[:7]],
                        "gripper_ctrl": round(float(self.data.ctrl[7]), 1),
                        "ee_target": [round(float(v), 4) for v in self.target_ee],
                    },
                })

            if self._renderer_dirty or self.renderer is None:
                if self.renderer is not None:
                    try:
                        self.renderer.close()
                    except Exception:
                        pass
                    self.renderer = None
                self.renderer = mujoco.Renderer(self.model, height=self.height, width=self.width)
                self._renderer_dirty = False

            self.renderer.update_scene(self.data, camera=self.camera_name)
            if self._is_osmesa:
                self.renderer.scene.flags[mujoco.mjtRndFlag.mjRND_SHADOW] = 0
                self.renderer.scene.flags[mujoco.mjtRndFlag.mjRND_REFLECTION] = 0
            rgb = self.renderer.render()
            buf = io.BytesIO()
            Image.fromarray(rgb).save(buf, format="JPEG", quality=76 if self._is_osmesa else 78)
            jpeg_bytes = buf.getvalue()

            telemetry = {
                "taskId": self.task_id,
                "taskName": TASK_SCENES[self.task_id]["name"],
                "qpos": [round(float(v), 3) for v in self.data.qpos[:7]],
                "eePos": [round(float(v), 3) for v in ee_pos],
                "targetEe": [round(float(v), 3) for v in self.target_ee],
                "gripperOpen": self.gripper_ctrl > 127.0,
                "contacts": int(self.data.ncon),
                "predictionError": round(self.prediction_error, 4),
                "objects": objects_state,
                "binPos": bin_pos,
                "camera": self.camera_name,
                "mirrorEnabled": self.mirror_enabled,
                "autoRecoveryEnabled": self.auto_recovery_enabled,
                "maxRecoveryAttempts": self.max_recovery_attempts,
                "recoveryInProgress": self.recovery_in_progress,
                "isRecording": self.is_recording,
                "recordedFrames": len(self.current_frames),
                "isReplaying": self.replay_frames is not None,
                "memory": self.memory.snapshot(),
                "status": self.status_text,
            }
            self.latest_jpeg = jpeg_bytes
            self.latest_telemetry = telemetry
            return jpeg_bytes, telemetry
