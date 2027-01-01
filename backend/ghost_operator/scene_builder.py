from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

PANDA_DIR = (
    Path(__file__).resolve().parent.parent
    / "assets"
    / "mujoco_menagerie"
    / "franka_emika_panda"
)
CUSTOM_SCENE_PATH = PANDA_DIR / "scene_custom_video.xml"


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, float(v)))


def _safe_name(raw: str, idx: int) -> str:
    cleaned = "".join(c if (c.isalnum() or c == "_") else "_" for c in (raw or "").lower()).strip("_")
    if not cleaned or cleaned[0].isdigit():
        cleaned = f"obj_{idx}"
    return cleaned[:28]


def build_mjcf_from_spec(scene_spec: dict[str, Any]) -> tuple[Path, list[str], bool]:
    """
    Safely generates a real-physics MuJoCo MJCF scene XML from a Gemini-extracted scene_spec.
    Zero eval() — every shape, dimension, mass, color, and position is clamped inside safe Panda workspace bounds.
    Returns (xml_path, movable_object_names, has_target_bin).
    """
    raw_objects = scene_spec.get("objects")
    if not isinstance(raw_objects, list) or not raw_objects:
        raw_objects = [
            {"name": "target_obj", "shape": "box", "size": [0.022, 0.022, 0.022], "color": [0.92, 0.22, 0.22, 1.0], "pos": [0.48, -0.14, 0.022], "movable": True},
        ]

    include_bin = bool(scene_spec.get("include_bin", True))
    bin_pos_raw = scene_spec.get("bin_pos") or [0.48, 0.26]
    bin_x = _clamp(bin_pos_raw[0] if len(bin_pos_raw) >= 1 else 0.48, 0.34, 0.62)
    bin_y = _clamp(bin_pos_raw[1] if len(bin_pos_raw) >= 2 else 0.26, -0.32, 0.32)

    materials_xml: list[str] = []
    bodies_xml: list[str] = []
    movable_names: list[str] = []
    used_names: set[str] = {"target_bin", "floor", "hand", "link0", "link1", "link2", "link3", "link4", "link5", "link6", "link7"}

    for idx, obj in enumerate(raw_objects[:8]):
        if not isinstance(obj, dict):
            continue
        name = _safe_name(str(obj.get("name") or f"obj_{idx}"), idx)
        while name in used_names:
            name = f"{name}_{idx}"
        used_names.add(name)

        shape = str(obj.get("shape") or "box").lower()
        if shape not in ("box", "cylinder", "sphere"):
            shape = "box"

        raw_size = obj.get("size") or [0.022, 0.022, 0.022]
        if shape == "box":
            sx = _clamp(raw_size[0] if len(raw_size) > 0 else 0.022, 0.014, 0.09)
            sy = _clamp(raw_size[1] if len(raw_size) > 1 else 0.022, 0.014, 0.09)
            sz = _clamp(raw_size[2] if len(raw_size) > 2 else 0.022, 0.012, 0.07)
            size_attr = f"{sx:.4f} {sy:.4f} {sz:.4f}"
            half_h = sz
        elif shape == "cylinder":
            r = _clamp(raw_size[0] if len(raw_size) > 0 else 0.024, 0.014, 0.055)
            h = _clamp(raw_size[1] if len(raw_size) > 1 else 0.032, 0.010, 0.07)
            size_attr = f"{r:.4f} {h:.4f}"
            half_h = h
        else:  # sphere
            r = _clamp(raw_size[0] if len(raw_size) > 0 else 0.024, 0.015, 0.045)
            size_attr = f"{r:.4f}"
            half_h = r

        raw_pos = obj.get("pos") or [0.48, -0.14 + idx * 0.12, half_h]
        px = _clamp(raw_pos[0] if len(raw_pos) > 0 else 0.48, 0.32, 0.62)
        py = _clamp(raw_pos[1] if len(raw_pos) > 1 else (-0.16 + idx * 0.12), -0.32, 0.32)
        pz = max(half_h + 0.001, _clamp(raw_pos[2] if len(raw_pos) > 2 else half_h + 0.001, half_h + 0.001, 0.25))

        raw_col = obj.get("color") or [0.85, 0.85, 0.88, 1.0]
        r_c = _clamp(raw_col[0] if len(raw_col) > 0 else 0.85, 0.05, 1.0)
        g_c = _clamp(raw_col[1] if len(raw_col) > 1 else 0.85, 0.05, 1.0)
        b_c = _clamp(raw_col[2] if len(raw_col) > 2 else 0.88, 0.05, 1.0)
        mat_name = f"mat_{name}"
        materials_xml.append(
            f'    <material name="{escape(mat_name)}" rgba="{r_c:.2f} {g_c:.2f} {b_c:.2f} 1" specular="0.35" shininess="0.45"/>'
        )

        movable = bool(obj.get("movable", True))
        mass = _clamp(obj.get("mass", 0.03), 0.015, 0.12)
        if movable:
            movable_names.append(name)
            bodies_xml.append(
                f'    <body name="{escape(name)}" pos="{px:.4f} {py:.4f} {pz:.4f}">\n'
                f'      <freejoint name="{escape(name)}_joint"/>\n'
                f'      <geom name="{escape(name)}_geom" type="{shape}" size="{size_attr}" material="{escape(mat_name)}" '
                f'mass="{mass:.3f}" friction="3.0 0.05 0.02" condim="6" margin="0.0005" solref="0.004 1" solimp="0.95 0.995 0.001"/>\n'
                f'    </body>'
            )
        else:
            bodies_xml.append(
                f'    <body name="{escape(name)}" pos="{px:.4f} {py:.4f} {pz:.4f}">\n'
                f'      <geom name="{escape(name)}_geom" type="{shape}" size="{size_attr}" material="{escape(mat_name)}" '
                f'friction="1.6 0.03 0.01" condim="4" solref="0.004 1"/>\n'
                f'    </body>'
            )

    bin_xml = ""
    if include_bin:
        bin_xml = f"""
    <body name="target_bin" pos="{bin_x:.4f} {bin_y:.4f} 0.0">
      <geom name="bin_base" type="box" size="0.115 0.115 0.012" pos="0 0 0.012" material="bin_floor_mat"
        friction="1.4 0.02 0.01" condim="4" solref="0.004 1"/>
      <geom name="bin_w1" type="box" size="0.128 0.013 0.036" pos="0 0.115 0.036" material="bin_wall_mat"/>
      <geom name="bin_w2" type="box" size="0.128 0.013 0.036" pos="0 -0.115 0.036" material="bin_wall_mat"/>
      <geom name="bin_w3" type="box" size="0.013 0.102 0.036" pos="0.115 0 0.036" material="bin_wall_mat"/>
      <geom name="bin_w4" type="box" size="0.013 0.102 0.036" pos="-0.115 0 0.036" material="bin_wall_mat"/>
    </body>"""

    xml = f"""<mujoco model="modular_robotics_custom_video">
  <include file="panda.xml"/>

  <option timestep="0.002" iterations="60" integrator="implicitfast" impratio="10" gravity="0 0 -9.81"/>

  <visual>
    <headlight diffuse="0.78 0.78 0.80" ambient="0.38 0.38 0.40" specular="0.22 0.22 0.22"/>
    <rgba haze="0.015 0.015 0.02 1"/>
    <quality shadowsize="2048"/>
    <global offwidth="960" offheight="540"/>
  </visual>

  <asset>
    <texture type="skybox" builtin="gradient" rgb1="0.08 0.08 0.09" rgb2="0.01 0.01 0.01" width="512" height="512"/>
    <texture type="2d" name="studio_grid" builtin="checker" mark="edge"
      rgb1="0.06 0.06 0.07" rgb2="0.04 0.04 0.05" markrgb="0.18 0.18 0.2" width="300" height="300"/>
    <material name="studio_floor" texture="studio_grid" texuniform="true" texrepeat="10 10" reflectance="0.12"/>
    <material name="bin_wall_mat" rgba="0.36 0.38 0.42 1" specular="0.35" shininess="0.45"/>
    <material name="bin_floor_mat" rgba="0.14 0.15 0.18 1"/>
{chr(10).join(materials_xml)}
  </asset>

  <worldbody>
    <light pos="0.8 -0.8 2.2" dir="-0.3 0.3 -1" diffuse="0.95 0.95 0.95" specular="0.35 0.35 0.35" castshadow="true"/>
    <light pos="-0.6 1.0 1.8" dir="0.3 -0.4 -1" diffuse="0.45 0.45 0.5" castshadow="false"/>

    <camera name="front_cam" pos="1.82 -0.86 1.08" xyaxes="0.46 0.89 0.0 -0.37 0.19 0.91" fovy="46"/>
    <camera name="overhead_cam" pos="0.44 0.0 2.02" xyaxes="0 1 0 -1 0 0" fovy="46"/>
    <camera name="side_cam" pos="0.45 -1.82 0.96" xyaxes="1 0 0 0 0.30 0.95" fovy="46"/>

    <geom name="floor" size="0 0 0.05" type="plane" material="studio_floor"
      friction="1.2 0.02 0.01" solref="0.004 1" solimp="0.95 0.99 0.001"/>
{bin_xml}
{chr(10).join(bodies_xml)}
  </worldbody>
</mujoco>
"""
    CUSTOM_SCENE_PATH.write_text(xml, encoding="utf-8")
    return CUSTOM_SCENE_PATH, movable_names, include_bin

