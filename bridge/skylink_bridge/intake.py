"""Checks what a browser sends before anything reaches a drone.

Anything that comes over the WebSocket is untrusted: a bug in the dashboard,
an old tab, or a person typing in the browser console. A message that fails a
check never causes a MAVLink send and never raises: it gets a `bad_request`
answer (when we know whom to answer) or is skipped.
"""
from __future__ import annotations

import json
import math

from skylink_bridge.commands import ACTIONS

MAX_TEXT = 8192          # a command is ~100 bytes, a 50-point route ~3 KB
MAX_REQUEST_ID = 64
MAX_WAYPOINTS = 50
ALT_MIN_M, ALT_MAX_M = 2, 120   # above home; 120 m is the usual legal ceiling for drones
UPLOAD = "upload_route"
CHAOS = "chaos"
CUT_MAX_S = 60


def command_result(request_id: str, drone_id: int | None, action: str,
                   result: str, text: str) -> dict:
    return {"type": "command_result", "request_id": request_id, "drone_id": drone_id,
            "action": action, "result": result, "text": text}


def _is_int(x) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)   # in Python, True is an int


def _is_number(x) -> bool:
    """A real, finite number. JSON may carry NaN/Infinity, and Python's True is an int."""
    if not isinstance(x, (int, float)) or isinstance(x, bool):
        return False
    try:
        return math.isfinite(x)
    except OverflowError:   # an int too big for a float, e.g. 10**400
        return False


def _valid_request_id(x) -> bool:
    return isinstance(x, str) and 0 < len(x) <= MAX_REQUEST_ID


def _load(text: str):
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        return None
    try:
        msg = json.loads(text)
    except ValueError:
        return None
    return msg if isinstance(msg, dict) else None


def _waypoints(raw) -> tuple[list[dict] | None, str | None]:
    """Checked copy of a route (all floats), or why not. Numbered from 1, as the operator sees them."""
    if not isinstance(raw, list) or not 1 <= len(raw) <= MAX_WAYPOINTS:
        return None, f"waypoints must be a list of 1-{MAX_WAYPOINTS} points"
    out = []
    for n, wp in enumerate(raw, start=1):
        if not isinstance(wp, dict) or not all(_is_number(wp.get(k)) for k in ("lat", "lon", "alt_m")):
            return None, f"waypoint {n}: lat, lon and alt_m must be numbers"
        lat, lon, alt = float(wp["lat"]), float(wp["lon"]), float(wp["alt_m"])
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return None, f"waypoint {n}: lat must be -90..90 and lon -180..180"
        if lat == 0 and lon == 0:
            return None, f"waypoint {n}: 0,0 is not a real position"
        if not ALT_MIN_M <= alt <= ALT_MAX_M:
            return None, f"waypoint {n}: alt_m must be {ALT_MIN_M}-{ALT_MAX_M} m"
        out.append({"lat": lat, "lon": lon, "alt_m": alt})
    return out, None


def parse_message(text: str) -> tuple[dict | None, str | None]:
    """(message, None) if `text` is a valid `command`, `upload_route` or `chaos`, else (None, why not).
    All come back with an "action" ("upload_route" for an upload, "chaos" for chaos),
    so answers look the same."""
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        return None, f"message is over {MAX_TEXT} bytes or not text"
    msg = _load(text)
    if msg is None:
        return None, "not a JSON object"
    kind = msg.get("type")
    if kind not in ("command", UPLOAD, CHAOS):
        return None, f"unknown message type {str(kind)[:20]!r}"
    if not _valid_request_id(msg.get("request_id")):
        return None, f"request_id must be a string of 1-{MAX_REQUEST_ID} characters"
    if not _is_int(msg.get("drone_id")):
        return None, "drone_id must be a whole number"
    if kind == UPLOAD:
        waypoints, error = _waypoints(msg.get("waypoints"))
        if error is not None:
            return None, error
        return {"type": UPLOAD, "request_id": msg["request_id"], "drone_id": msg["drone_id"],
                "action": UPLOAD, "waypoints": waypoints}, None
    if kind == CHAOS:
        drop, cut = msg.get("drop_percent"), msg.get("cut_s")
        if not (_is_int(drop) and 0 <= drop <= 100):
            return None, "drop_percent must be a whole number 0-100"
        if not (_is_number(cut) and 0 <= cut <= CUT_MAX_S):
            return None, f"cut_s must be a number 0-{CUT_MAX_S}"
        return {"type": CHAOS, "request_id": msg["request_id"], "drone_id": msg["drone_id"],
                "action": CHAOS, "drop_percent": drop, "cut_s": float(cut)}, None
    if msg.get("action") not in ACTIONS:
        return None, f"action must be one of {', '.join(ACTIONS)}"
    return {k: msg[k] for k in ("type", "request_id", "drone_id", "action")}, None


def bad_request_reply(text: str, error: str) -> str | None:
    """The JSON answer to a bad message, or None if it has no usable request_id
    (then the sender could not match an answer anyway)."""
    msg = _load(text)
    if msg is None or not _valid_request_id(msg.get("request_id")):
        return None
    drone_id = msg["drone_id"] if _is_int(msg.get("drone_id")) else None
    kind = msg.get("type")
    action = (kind if kind in (UPLOAD, CHAOS)
              else msg["action"] if msg.get("action") in ACTIONS else "")
    return json.dumps(command_result(msg["request_id"], drone_id, action, "bad_request", error),
                      separators=(",", ":"))
