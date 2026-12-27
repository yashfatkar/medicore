"""Prompts are files with a version, reviewed like code."""
import json
from dataclasses import dataclass
from pathlib import Path

FOLDER = Path(__file__).parent.parent / "prompts"


@dataclass(frozen=True)
class Prompt:
    task: str
    version: str
    text: str
    approved: bool

    @property
    def name(self) -> str:
        return f"{self.task}/{self.version}"


def load_prompts(folder: Path = FOLDER, drills: bool = False) -> dict[str, Prompt]:
    registry = json.loads((folder / "registry.json").read_text("utf-8"))
    prompts = {}
    for task, versions in registry.items():
        if sum(v["status"] == "approved" for v in versions) != 1:
            raise ValueError(f"{task}: exactly one version must be approved")
        for v in versions:
            if v["status"] == "drill" and not drills:
                continue
            if not v["owner"] or not v["why"]:
                raise ValueError(f"{task}/{v['version']}: owner and reason are required")
            p = Prompt(task, v["version"], (folder / task / f"{v['version']}.md").read_text("utf-8").strip(), v["status"] == "approved")
            prompts[p.name] = p
    return prompts
