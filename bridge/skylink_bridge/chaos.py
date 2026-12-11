"""A test switch that makes one drone's link bad on purpose.

Over TCP on one machine nothing is ever lost: TCP sends a lost packet again. So
to see a bad link, the bridge throws incoming packets away itself. It does this
BEFORE it counts them, so the link quality math sees real gaps in the sequence
numbers, like on a real radio link.

A "cut" drops everything for some seconds. The socket still delivers packets
then (we just ignore them), so the 5 s silence rule must not fire. The link
keeps its own clock for that: see `_last_wire_rx` in link.py.
"""
from __future__ import annotations

import random


class Chaos:
    def __init__(self, rng=random.random) -> None:
        self._rng = rng               # a function that gives 0.0 up to 1.0; tests pass a fake
        self.drop_percent = 0
        self.cut_until = 0.0          # monotonic time when the cut ends; 0 = no cut

    def set(self, drop_percent: int, cut_s: float, now: float) -> None:
        """Set the whole switch. Every call replaces the old state: (0, 0) is "off"."""
        self.drop_percent = drop_percent
        self.cut_until = now + cut_s if cut_s > 0 else 0.0

    def drop(self, now: float) -> bool:
        """Throw this incoming packet away?"""
        if now < self.cut_until:
            return True
        return self.drop_percent > 0 and self._rng() * 100 < self.drop_percent

    def cut_left_s(self, now: float) -> float:
        return round(max(0.0, self.cut_until - now), 1)

    def describe(self, now: float) -> str:
        parts = []
        if self.drop_percent > 0:
            parts.append(f"dropping {self.drop_percent} % of packets")
        if self.cut_left_s(now) > 0:
            parts.append(f"cut for {self.cut_left_s(now):g} s")
        return ", ".join(parts) or "off"
