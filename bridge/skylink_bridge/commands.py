"""Commands to one copter: send a COMMAND_LONG, wait for its COMMAND_ACK, report a result.

MAVLink is a radio protocol, so nothing guarantees an answer. Each step waits at
most TIMEOUT_S, then we report "no_answer". An ACK names only the command id
(400, 176, ...), not who asked, so we keep ONE pending command per drone and match
by id. A new command replaces the pending one ("last command wins"): an operator
who presses Land must never wait behind a stuck Take off.

A replaced command's ACK may still arrive. Its id can be the same as the new
command's (hold and land are both 176), so we remember that one ACK is still owed
for that id and skip it, for up to TIMEOUT_S.

Why a command was refused: ArduPilot says it in a STATUSTEXT ("Arm: RTL mode not
armable"), often just AFTER the ACK. So on a refusal we wait up to REASON_WAIT_S
for that text. Only texts that arrive after the current step was sent count: an
old text belongs to an older command.

This module only decides what to send and what an answer means. It never touches
a socket: `send(command_id, [p1..p7])` is given to it (by VehicleLink, or by a test).
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable

ACTIONS = ("arm", "disarm", "takeoff", "hold", "rtl", "land", "start", "resume")

ARM_DISARM = 400      # MAV_CMD_COMPONENT_ARM_DISARM
DO_SET_MODE = 176     # MAV_CMD_DO_SET_MODE
NAV_TAKEOFF = 22      # MAV_CMD_NAV_TAKEOFF
CUSTOM_MODE = 1       # DO_SET_MODE param1: "param2 is the autopilot's own mode number"

# hold = GUIDED (user, 2026-12-07): it holds position AND height with no radio. LOITER takes
# its height from the pilot's throttle stick; with no radio (our sim) that reads as "down",
# so a LOITER drone sinks and lands.
COPTER_MODES = {"auto": 3, "guided": 4, "hold": 4, "rtl": 6, "land": 9}
TAKEOFF_ALT_M = 10
TIMEOUT_S = 3.0
REASON_WAIT_S = 0.5   # after a refusal, how long we wait for the drone to say why
REASON_MAX_SEVERITY = 4   # MAV_SEVERITY WARNING or worse; NOTICE/INFO/DEBUG are chatter

ACCEPTED = 0
IN_PROGRESS = 5
RESULT_NAMES = {0: "ACCEPTED", 1: "TEMPORARILY_REJECTED", 2: "DENIED", 3: "UNSUPPORTED",
                4: "FAILED", 5: "IN_PROGRESS", 6: "CANCELLED"}

Step = tuple[int, list[float]]   # (command id, params 1..7)


def _mode(mode: int) -> Step:
    return (DO_SET_MODE, [CUSTOM_MODE, mode, 0, 0, 0, 0, 0])


GUIDED = _mode(COPTER_MODES["guided"])
AUTO = _mode(COPTER_MODES["auto"])          # fly the uploaded route
MODE_NAMES = {3: "AUTO", 4: "GUIDED", 5: "LOITER", 6: "RTL", 9: "LAND"}


def step_name(step: Step) -> str:
    """For the operator: which step stopped a two-step command."""
    command_id, params = step
    if command_id == DO_SET_MODE:
        return f"switch to {MODE_NAMES.get(int(params[1]), params[1])}"
    if command_id == ARM_DISARM:
        return "arm" if params[0] == 1 else "disarm"
    if command_id == NAV_TAKEOFF:
        return "take off"
    return f"command {command_id}"


def steps_for(action: str) -> list[Step]:
    """What we send, in order. Each step must be ACCEPTED before the next one goes out."""
    if action == "arm":       # ArduPilot won't arm in RTL or LAND (where a drone sits after
        return [GUIDED, (ARM_DISARM, [1, 0, 0, 0, 0, 0, 0])]   # landing): GUIDED first
    if action == "disarm":
        return [(ARM_DISARM, [0, 0, 0, 0, 0, 0, 0])]
    if action == "takeoff":   # ArduPilot only takes off in GUIDED
        return [GUIDED, (NAV_TAKEOFF, [0, 0, 0, 0, 0, 0, TAKEOFF_ALT_M])]
    if action == "start":     # needs a route on the drone (the bridge checks): climb, then fly it
        return [GUIDED, (ARM_DISARM, [1, 0, 0, 0, 0, 0, 0]),
                (NAV_TAKEOFF, [0, 0, 0, 0, 0, 0, TAKEOFF_ALT_M]), AUTO]
    if action == "resume":    # AUTO again: the drone goes on from the waypoint it was flying to
        return [AUTO]
    if action in ("hold", "rtl", "land"):
        return [_mode(COPTER_MODES[action])]
    raise ValueError(f"unknown action {action!r}")


@dataclass
class Pending:
    action: str
    request_id: str
    client_id: int
    steps: list[Step]
    step: int
    deadline: float
    reason: str | None = None     # first warning-or-worse text since this step was sent
    refused: str | None = None    # MAV_RESULT name once refused; then we only wait for `reason`

    @property
    def command_id(self) -> int:
        return self.steps[self.step][0]

    def result(self, result: str, text: str = "") -> dict:
        return {"request_id": self.request_id, "client_id": self.client_id,
                "action": self.action, "result": result, "text": text}

    def where(self, text: str) -> str:
        """Two-step commands say which step stopped them; earlier steps DID happen
        (no undo: an undo is one more command that can fail, user 2026-12-03)."""
        if len(self.steps) == 1:
            return text
        return f"step {self.step + 1}/{len(self.steps)} ({step_name(self.steps[self.step])}): {text}"

    def refusal(self) -> dict:
        return self.result("refused", self.where(
            f"{self.refused}: {self.reason}" if self.reason else self.refused))


class CommandTracker:
    def __init__(self, send: Callable[[int, list[float]], None]) -> None:
        self._send = send
        self.pending: Pending | None = None
        # ACKs still owed to commands we replaced: command id -> expiry times.
        # The drone answers in order, so the next ACK with that id is the old one's.
        self._owed: dict[int, list[float]] = {}
        # After replacing a refusal whose reason hadn't come yet, that reason may still be
        # on its way. Texts before this time belong to the old command, not the new one.
        self._quiet_until = 0.0

    def start(self, action: str, request_id: str, client_id: int, now: float) -> list[dict]:
        out = []
        if self.pending is not None:
            old = self.pending
            if old.refused:                    # its ACK already came
                out.append(old.refusal())
                if old.reason is None:         # ...but not its reason: don't lend it to the new one
                    self._quiet_until = now + REASON_WAIT_S
            else:                              # its ACK may still be on the way
                self._owed.setdefault(old.command_id, []).append(now + TIMEOUT_S)
                out.append(old.result("superseded", f"replaced by {action}"))
        self.pending = Pending(action, request_id, client_id, steps_for(action), 0, now + TIMEOUT_S)
        self._send_step(now)
        return out

    def on_ack(self, command: int, result: int, now: float) -> list[dict]:
        if self._take_owed(command, now):
            return []                          # the late answer of a replaced command
        p = self.pending
        if p is None or p.refused or command != p.command_id:
            return []                          # not the answer we wait for
        if result == IN_PROGRESS:
            p.deadline = now + TIMEOUT_S       # the drone is working on it: keep waiting
            return []
        if result != ACCEPTED:
            p.refused = RESULT_NAMES.get(result, f"RESULT {result}")
            if p.reason is not None:           # the drone already said why
                return self._finish(p.refusal())
            p.deadline = now + REASON_WAIT_S   # the why usually comes right after
            return []
        if p.step + 1 < len(p.steps):          # GUIDED done: now arm / climb
            p.step += 1
            self._send_step(now)
            return []
        return self._finish(p.result("accepted"))

    def on_text(self, severity: int, text: str, now: float) -> list[dict]:
        """Every STATUSTEXT from this drone. The first warning since the step was sent
        is kept as the reason, in case this step is refused."""
        p = self.pending
        if p is None or severity > REASON_MAX_SEVERITY or p.reason is not None:
            return []
        if now < self._quiet_until:            # probably the replaced command's late reason
            return []
        p.reason = text
        return self._finish(p.refusal()) if p.refused else []

    def check_timeouts(self, now: float) -> list[dict]:
        p = self.pending
        if p is None or now < p.deadline:
            return []
        if p.refused:                          # no reason came: refuse without one
            return self._finish(p.refusal())
        return self._finish(p.result("no_answer", p.where(f"waited {TIMEOUT_S:.0f} s")))

    def _take_owed(self, command: int, now: float) -> bool:
        owed = [t for t in self._owed.get(command, []) if t > now]   # forget expired ones
        if not owed:
            self._owed.pop(command, None)
            return False
        self._owed[command] = owed[1:]
        return True

    def _finish(self, result: dict) -> list[dict]:
        self.pending = None
        return [result]

    def _send_step(self, now: float) -> None:
        p = self.pending
        p.deadline = now + TIMEOUT_S
        p.reason = None                        # texts about an earlier step don't count
        command_id, params = p.steps[p.step]
        self._send(command_id, params)
