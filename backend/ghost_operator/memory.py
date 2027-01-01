import json
import time
from pathlib import Path
from typing import Any, Optional

MEMORY_FILE = Path(__file__).resolve().parent.parent / "data" / "agent_memory.json"
MEMORY_FILE.parent.mkdir(parents=True, exist_ok=True)


class AgenticMemory:
    """
    Episodic & Working Memory for Ghost Operator.
    Remembers:
    - The active/last instruction the user asked the robot to perform
    - Whether it succeeded, failed, or is currently recovering
    - What failure occurred (slip, knock, missed grasp) and Gemini's diagnosis
    - What next action should be executed
    """

    def __init__(self) -> None:
        self.active_goal: Optional[dict[str, Any]] = None
        self.history: list[dict[str, Any]] = []
        self.lessons: list[str] = []
        self._load()

    def _load(self) -> None:
        if not MEMORY_FILE.exists():
            return
        try:
            data = json.loads(MEMORY_FILE.read_text(encoding="utf-8"))
            self.history = list(data.get("history", []))[:15]
            self.lessons = list(data.get("lessons", []))[:8]
        except Exception:
            pass

    def _save(self) -> None:
        try:
            MEMORY_FILE.write_text(
                json.dumps({"history": self.history[:15], "lessons": self.lessons[:8]}, indent=2),
                encoding="utf-8",
            )
        except Exception:
            pass

    def start_goal(
        self,
        instruction: str,
        skill: str,
        target_object: str = "red_cube",
        destination: Optional[str] = None,
        max_attempts: int = 3,
    ) -> dict[str, Any]:
        self.active_goal = {
            "id": f"goal-{int(time.time() * 1000)}",
            "instruction": instruction,
            "skill": skill,
            "target_object": target_object,
            "destination": destination or "target_bin",
            "attempts": 1,
            "max_attempts": max_attempts,
            "status": "executing",
            "failure_reason": None,
            "gemini_diagnosis": None,
            "next_step": f"Execute {skill} on {target_object}",
            "started_at": int(time.time() * 1000),
        }
        return self.active_goal

    def record_failure(self, reason: str) -> Optional[dict[str, Any]]:
        if not self.active_goal:
            return None
        self.active_goal["failure_reason"] = reason
        if self.active_goal["attempts"] < self.active_goal["max_attempts"]:
            self.active_goal["status"] = "recovering"
            self.active_goal["next_step"] = f"Autonomous Gemini recovery (attempt {self.active_goal['attempts'] + 1}/{self.active_goal['max_attempts']})"
        else:
            self.active_goal["status"] = "failed"
            self.active_goal["next_step"] = "Max recovery attempts reached — awaiting operator"
            self._archive_active()
        return self.active_goal

    def begin_recovery_attempt(self, diagnosis: str, next_step: str, lesson: Optional[str] = None) -> None:
        if not self.active_goal:
            return
        self.active_goal["attempts"] += 1
        self.active_goal["status"] = "executing"
        self.active_goal["gemini_diagnosis"] = diagnosis
        self.active_goal["next_step"] = next_step
        if lesson and lesson not in self.lessons:
            self.lessons.insert(0, lesson)
            self.lessons = self.lessons[:8]
            self._save()

    def mark_succeeded(self, note: str = "Verified at target") -> None:
        if not self.active_goal:
            return
        self.active_goal["status"] = "succeeded"
        self.active_goal["next_step"] = note
        self._archive_active()

    def _archive_active(self) -> None:
        if not self.active_goal:
            return
        entry = {
            **self.active_goal,
            "finished_at": int(time.time() * 1000),
        }
        self.history.insert(0, entry)
        self.history = self.history[:15]
        self._save()

    def clear(self) -> None:
        self.active_goal = None
        self.history = []
        self.lessons = []
        self._save()

    def snapshot(self) -> dict[str, Any]:
        return {
            "activeGoal": self.active_goal,
            "lastCompleted": self.history[0] if self.history else None,
            "history": self.history[:8],
            "lessons": self.lessons[:5],
        }

    def to_prompt_context(self) -> dict[str, Any]:
        return {
            "active_goal": self.active_goal,
            "recent_history": [
                {
                    "instruction": h["instruction"],
                    "status": h["status"],
                    "attempts": h["attempts"],
                    "failure_reason": h.get("failure_reason"),
                    "next_step": h.get("next_step"),
                }
                for h in self.history[:5]
            ],
            "learned_lessons": self.lessons[:4],
        }

