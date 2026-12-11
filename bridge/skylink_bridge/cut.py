"""Cut a recorded run into one clip per (drone, flight) for the public page (Lesson 11).

The bridge records everything it sends into one bridge.jsonl per run (recorder.py).
This script picks one drone, finds its flights (armed -> disarmed), and writes each as
its own clip: that drone's messages only, a little before take-off and after landing,
with times starting at 0. The drone's route is put first: it was usually sent before
take-off, outside the window, and the page needs it to draw the line.

Run (from bridge/):
  uv run cut-recording <run folder> 1=grid-survey 2=perimeter-patrol
It writes web/public/recordings/<name>.jsonl, updates index.json there, and copies
the run's .tlog files to demo/tlog/<run>/.
"""
from __future__ import annotations

import json
import shutil
import sys
from pathlib import Path

FORMAT = 1
PAD_S = 3.0   # seconds kept before take-off and after landing
REPO = Path(__file__).resolve().parents[2]
CLIPS_DIR = REPO / "web" / "public" / "recordings"
TLOG_DIR = REPO / "demo" / "tlog"


def read_run(path: Path) -> tuple[dict, list[dict]]:
    """Header line, then the {"t", "msg"} lines."""
    lines = [json.loads(line) for line in Path(path).read_text().splitlines() if line.strip()]
    return lines[0], lines[1:]


def find_flights(entries: list[dict], drone_id: int) -> list[tuple[float, float]]:
    """(armed at, disarmed at) from this drone's snapshots. A flight still armed when the
    run stopped ends at its last snapshot."""
    flights: list[tuple[float, float]] = []
    start = last = None
    for e in entries:
        m = e["msg"]
        if m.get("type") != "snapshot" or m.get("drone_id") != drone_id:
            continue
        last = e["t"]
        armed = (m.get("status") or {}).get("armed")   # None = not known yet: no change
        if armed and start is None:
            start = e["t"]
        elif armed is False and start is not None:
            flights.append((start, e["t"]))
            start = None
    if start is not None:
        flights.append((start, last))
    return flights


def cut_flight(entries: list[dict], drone_id: int, start: float, end: float,
               pad_s: float = PAD_S) -> list[dict]:
    """This drone's messages from start - pad to end + pad, times moved to start at 0."""
    lo, hi = max(0.0, start - pad_s), end + pad_s
    route = None   # the newest route sent before the window
    clip: list[dict] = []
    for e in entries:
        m = e["msg"]
        if m.get("drone_id") != drone_id:
            continue
        if e["t"] < lo:
            if m.get("type") == "route":
                route = m
            continue
        if e["t"] > hi:
            break
        clip.append({"t": round(e["t"] - lo, 3), "msg": m})
    # A route uploaded inside the window, before take-off, is the one the drone flies:
    # an older one at t = 0 would draw the wrong line until it arrives.
    take_off = start - lo
    new_route = any(c["msg"].get("type") == "route" and c["t"] <= take_off for c in clip)
    if route is not None and not new_route:
        clip.insert(0, {"t": 0.0, "msg": route})
    return clip


def _points(clip: list[dict]) -> int:
    for c in clip:
        if c["msg"].get("type") == "route":
            return len(c["msg"].get("waypoints") or [])
    return 0


def write_clip(folder: Path, name: str, drone_id: int, clip: list[dict], run_header: dict,
               window_start: float, run_name: str) -> dict:
    """Writes <name>.jsonl (header + clip) and returns its index entry."""
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    duration = clip[-1]["t"] if clip else 0.0
    header = {"skylink_recording": FORMAT, "name": name, "drone_id": drone_id,
              "duration_s": duration, "points": _points(clip), "from_run": run_name,
              "started_ms": run_header.get("started_ms", 0) + int(window_start * 1000)}
    with open(folder / f"{name}.jsonl", "w", encoding="utf-8") as f:
        for line in [header, *clip]:
            f.write(json.dumps(line, separators=(",", ":")) + "\n")
    return {"file": f"{name}.jsonl", "name": name, "drone_id": drone_id,
            "duration_s": duration, "points": header["points"]}


def update_index(folder: Path, entries: list[dict]) -> None:
    """index.json lists every clip; a clip cut again replaces its old entry."""
    path = Path(folder) / "index.json"
    old = json.loads(path.read_text())["recordings"] if path.exists() else []
    by_file = {e["file"]: e for e in entries}
    merged = [by_file.pop(e["file"], e) for e in old] + list(by_file.values())
    path.write_text(json.dumps({"recordings": merged}, indent=2) + "\n")


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    if len(args) < 2 or not all("=" in a for a in args[1:]):
        print("usage: cut-recording <run folder> <drone_id>=<name> ...", file=sys.stderr)
        sys.exit(2)
    run = Path(args[0])
    header, entries = read_run(run / "bridge.jsonl")
    made: list[dict] = []
    for pair in args[1:]:
        drone, name = pair.split("=", 1)
        flights = find_flights(entries, int(drone))
        if not flights:
            print(f"drone {drone}: no flight in this run", file=sys.stderr)
            continue
        for i, (start, end) in enumerate(flights):
            clip_name = name if len(flights) == 1 else f"{name}-{i + 1}"
            clip = cut_flight(entries, int(drone), start, end)
            entry = write_clip(CLIPS_DIR, clip_name, int(drone), clip, header,
                               max(0.0, start - PAD_S), run.name)
            made.append(entry)
            print(f"{entry['file']}: drone {drone}, {entry['duration_s']:.0f} s, "
                  f"{entry['points']} points, {len(clip)} messages")
    update_index(CLIPS_DIR, made)
    for tlog in sorted(run.glob("*.tlog")):
        dest = TLOG_DIR / run.name
        dest.mkdir(parents=True, exist_ok=True)
        shutil.copy2(tlog, dest / tlog.name)
    print(f"index: {CLIPS_DIR / 'index.json'}; tlogs: {TLOG_DIR / run.name}")


if __name__ == "__main__":
    main()
