"""Recorder (Lesson 11): saves what the browser gets, so the public page can play it later.

One folder per run:
- bridge.jsonl: a header line, then one line per message sent to every screen:
  {"t": <seconds since the run started>, "msg": <the message, exactly as sent>}
- port-<N>.tlog: the raw MAVLink from that copter (written by pymavlink, see link.py).
  QGroundControl and Mission Planner open it; the page never reads it.

`t` uses the monotonic clock: the wall clock can jump (network time, daylight saving),
and a replay needs the exact gaps between messages. The wall time is written once, in
the header. Answers to one screen (command_result) are not recorded: a replay has no
one who asked.
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

FORMAT = 1


class Recorder:
    def __init__(self, folder: Path, clock: Callable[[], float] = time.monotonic,
                 wall: Callable[[], float] = time.time) -> None:
        self.folder = Path(folder)
        self.folder.mkdir(parents=True, exist_ok=True)
        self._clock = clock
        self._start = clock()
        started = wall()
        # Line-buffered: each message is on disk at once, so Ctrl-C loses nothing.
        self._file = open(self.folder / "bridge.jsonl", "w", buffering=1, encoding="utf-8")
        self._file.write(json.dumps({
            "skylink_recording": FORMAT,
            "started": datetime.fromtimestamp(started, timezone.utc).isoformat(timespec="seconds"),
            "started_ms": int(started * 1000),
        }) + "\n")

    def write(self, text: str) -> None:
        """`text` is already JSON (as sent): put it in as is, no second encode."""
        if self._file.closed:
            return
        t = self._clock() - self._start
        self._file.write(f'{{"t":{t:.3f},"msg":{text}}}\n')

    def tlog_path(self, port: int) -> Path:
        return self.folder / f"port-{port}.tlog"

    def close(self) -> None:
        self._file.close()
