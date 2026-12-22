"""Carries a lanewright run's stop signal into the tools an agent runs anyway (look.py, heavy),
so no agent spends a turn of its own checking for it.
"""

import json
import os
import subprocess
import sys
from pathlib import Path


def primary_checkout():
    """The main checkout of this repository, also when this file runs from a linked worktree."""
    here = Path(__file__).resolve().parent
    r = subprocess.run(["git", "-C", str(here), "rev-parse", "--path-format=absolute", "--git-common-dir"],
                       capture_output=True, text=True)
    if r.returncode == 0 and r.stdout.strip():
        return Path(r.stdout.strip()).parent
    return here.parents[1]


# `worktrees` in .lanewright/profile.json; lanewright keeps its run state in .lanewright under it.
WORKTREES = Path(os.environ.get("UAR_WORKTREES") or primary_checkout() / ".claude" / "worktrees")


def stop_banner(paths):
    """'### STOP ...' when a path lies in a lane worktree of a run that is stopping, else ''.

    `lw stopcheck` decides; it is only started when some run has a STOP file.
    """
    state = WORKTREES / ".lanewright"
    if not any(state.glob("*/STOP")):
        return ""
    try:
        cli = json.loads((state / "profile.json").read_text())["cli"]
        r = subprocess.run(["node", cli, "--state", str(state), "stopcheck", *[p for p in paths if p]],
                           capture_output=True, text=True)
    except (OSError, ValueError, KeyError) as e:
        print(f"lane_stop: cannot ask lanewright whether the run is stopping: {e}", file=sys.stderr)
        return ""
    if r.returncode not in (0, 3):
        print(f"lane_stop: lw stopcheck failed: {r.stderr.strip()[-300:]}", file=sys.stderr)
    return r.stdout.strip() if r.returncode == 3 else ""
