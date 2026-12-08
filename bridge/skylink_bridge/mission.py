"""Route upload: the MAVLink mission handshake with one copter.

    bridge                         drone
    MISSION_COUNT (n items)  ->
                             <-    MISSION_REQUEST_INT (item 0)
    MISSION_ITEM_INT (item 0) ->
                             <-    MISSION_REQUEST_INT (item 1)
    ...                            ...
                             <-    MISSION_ACK (accepted, or why not)

The DRONE pulls the items, one at a time, by number. So it sets the pace (it
takes an item only when it has room for it), and when an item is lost on the
radio it simply asks for that number again: one loss costs one repeat, not the
whole route. We only answer what it asks for.

Nobody waits forever. If the drone goes quiet for STEP_TIMEOUT_S we repeat our
last message (the count, or the last item); after MAX_RESENDS repeats in a row,
or UPLOAD_TIMEOUT_S in all, the upload ends with "no_answer".

Only an ACCEPTED upload becomes the known `route`. A failed one makes it None
(unknown): after a broken upload we can't say what the drone holds.

After an accepted one we set the drone's current item, or ArduPilot keeps its old
index and Resume flies on from the middle of the new route (spec 8.4: the new route
from its first point). In the air (holding): point 1. On the ground: the take off
item, because ArduPilot enters AUTO on the ground only at a take off ("Auto: Missing
Takeoff Cmd", found live in Lesson 8); Start climbs, then flies to point 1.

Like commands.py, this module never touches a socket or the drone's state: it is
given `send_count`, `send_item`, `set_current` and `is_flying` (by VehicleLink, or by
a test).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable

import skylink_bridge  # noqa: F401  (sets MAVLINK20 before pymavlink loads)
from pymavlink import mavutil

from skylink_bridge.commands import NAV_TAKEOFF, TAKEOFF_ALT_M

NAV_WAYPOINT = 16           # MAV_CMD_NAV_WAYPOINT
FRAME_GLOBAL = 0            # MAV_FRAME_GLOBAL: altitude above sea level (home slot only)
FRAME_RELATIVE_ALT = 6      # MAV_FRAME_GLOBAL_RELATIVE_ALT_INT: altitude above home
TAKEOFF_SEQ = 1             # item 0 = home slot, item 1 = take off, then the route
FIRST_WP_SEQ = 2

STEP_TIMEOUT_S = 1.5        # quiet this long -> repeat our last message
MAX_RESENDS = 3             # repeats in a row before we give up
UPLOAD_TIMEOUT_S = 8.0      # whole upload; under the page's 10 s "bridge silent"
ACCEPTED = 0                # MAV_MISSION_ACCEPTED
INVALID_SEQUENCE = 13       # MAV_MISSION_INVALID_SEQUENCE: "I didn't ask for that item"

ACTION = "upload_route"


@dataclass
class MissionItem:
    seq: int
    frame: int
    command: int
    x: int                  # lat * 1e7
    y: int                  # lon * 1e7
    z: float                # altitude, m
    param1: float = 0
    param2: float = 0
    param3: float = 0
    param4: float = 0


def _e7(deg: float) -> int:
    return round(deg * 1e7)


def mission_items(waypoints: list[dict], home_lat: float, home_lon: float) -> list[MissionItem]:
    """What the drone gets: the home slot (ArduPilot overwrites it with its real
    home), a take off to TAKEOFF_ALT_M, then one waypoint per route point."""
    items = [MissionItem(0, FRAME_GLOBAL, NAV_WAYPOINT, _e7(home_lat), _e7(home_lon), 0),
             MissionItem(TAKEOFF_SEQ, FRAME_RELATIVE_ALT, NAV_TAKEOFF, 0, 0, TAKEOFF_ALT_M)]
    for i, wp in enumerate(waypoints):
        items.append(MissionItem(FIRST_WP_SEQ + i, FRAME_RELATIVE_ALT, NAV_WAYPOINT,
                                 _e7(wp["lat"]), _e7(wp["lon"]), wp["alt_m"]))
    return items


def route_index(seq: int | None, route: list | None) -> int | None:
    """Mission item number -> index into the route's points (None: not a route point)."""
    if seq is None or route is None:
        return None
    i = seq - FIRST_WP_SEQ
    return i if 0 <= i < len(route) else None


def item_name(seq: int, points: int) -> str:
    """How the operator counts: route points from 1, plus the two setup items."""
    if seq == 0:
        return "the home slot"
    if seq < FIRST_WP_SEQ:
        return "the takeoff item"
    return f"point {seq - FIRST_WP_SEQ + 1} of {points}"


def _result_name(result: int) -> str:
    entry = mavutil.mavlink.enums["MAV_MISSION_RESULT"].get(result)
    return f"RESULT {result}" if entry is None else entry.name.removeprefix("MAV_")


@dataclass
class Upload:
    request_id: str
    client_id: int
    waypoints: list[dict]
    items: list[MissionItem]
    started: float
    last_heard: float                   # last time the drone asked for something (or we started)
    last_sent: int | None = None        # item number we sent last; None = only the count so far
    resends: int = 0                    # repeats in a row since the drone last asked
    asked: set[int] = field(default_factory=set)

    def result(self, result: str, text: str = "") -> dict:
        return {"request_id": self.request_id, "client_id": self.client_id,
                "action": ACTION, "result": result, "text": text}


class MissionUpload:
    def __init__(self, send_count: Callable[[int], None],
                 send_item: Callable[[MissionItem], None],
                 set_current: Callable[[int], None], is_flying: Callable[[], bool]) -> None:
        self._send_count = send_count
        self._send_item = send_item
        self._set_current = set_current
        self._is_flying = is_flying    # asked at the ACK: the drone may have moved since the start
        self.pending: Upload | None = None
        self.route: list[dict] | None = None   # the last route the drone ACCEPTED
        self.route_version = 0                 # bumps when `route` changes: time to tell the screens

    def start(self, request_id: str, client_id: int, waypoints: list[dict],
              home_lat: float, home_lon: float, now: float) -> list[dict]:
        if self.pending is not None:
            return [{"request_id": request_id, "client_id": client_id, "action": ACTION,
                     "result": "refused", "text": "upload already in progress"}]
        items = mission_items(waypoints, home_lat, home_lon)
        self.pending = Upload(request_id, client_id, waypoints, items, now, now)
        self._send_count(len(items))
        return []

    def on_request(self, seq: int, now: float) -> list[dict]:
        """MISSION_REQUEST(_INT): the drone pulls item `seq` (again, if it was lost)."""
        u = self.pending
        if u is None or not 0 <= seq < len(u.items):
            return []
        u.last_heard, u.resends, u.last_sent = now, 0, seq
        u.asked.add(seq)
        self._send_item(u.items[seq])
        return []

    def on_ack(self, result: int, now: float) -> list[dict]:
        u = self.pending
        if u is None:
            return []
        if result == INVALID_SEQUENCE:
            return []   # our resend crossed its next request: harmless, it asks again
        if result == ACCEPTED:
            self._set_route(u.waypoints)
            self._set_current(FIRST_WP_SEQ if self._is_flying() else TAKEOFF_SEQ)
            return self._finish(u.result("accepted"))
        return self._fail(u.result("refused", _result_name(result)))

    def check_timeouts(self, now: float) -> list[dict]:
        u = self.pending
        if u is None:
            return []
        n, points = len(u.items), len(u.waypoints)
        if now - u.started >= UPLOAD_TIMEOUT_S:
            asked = len([s for s in u.asked if s >= FIRST_WP_SEQ])
            return self._fail(u.result("no_answer",
                f"upload took over {UPLOAD_TIMEOUT_S:.0f} s (drone asked for {asked} of {points} points)"))
        if now - u.last_heard < STEP_TIMEOUT_S * (u.resends + 1):
            return []
        if u.resends >= MAX_RESENDS:
            where = ("drone never asked for an item" if u.last_sent is None
                     else f"drone stopped asking after {item_name(u.last_sent, points)}")
            return self._fail(u.result("no_answer", where))
        u.resends += 1
        if u.last_sent is None:
            self._send_count(n)                  # maybe the count was lost: say it again
        else:
            self._send_item(u.items[u.last_sent])
        return []

    def _set_route(self, route: list[dict] | None) -> None:
        self.route = route
        self.route_version += 1

    def _fail(self, result: dict) -> list[dict]:
        if self.route is not None:              # we no longer know what the drone holds
            self._set_route(None)
        return self._finish(result)

    def _finish(self, result: dict) -> list[dict]:
        self.pending = None
        return [result]
