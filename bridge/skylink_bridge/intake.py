"""Checks what a browser sends before anything reaches a drone.

Anything that comes over the WebSocket is untrusted: a bug in the dashboard,
an old tab, or a person typing in the browser console. A message that fails a
check never causes a MAVLink send and never raises: it gets a `bad_request`
answer (when we know whom to answer) or is skipped.
"""
from __future__ import annotations

import json

from skylink_bridge.commands import ACTIONS

MAX_TEXT = 1024          # a command is about 100 bytes; anything this big is not one
MAX_REQUEST_ID = 64


def command_result(request_id: str, drone_id: int | None, action: str,
                   result: str, text: str) -> dict:
    return {"type": "command_result", "request_id": request_id, "drone_id": drone_id,
            "action": action, "result": result, "text": text}


def _is_int(x) -> bool:
    return isinstance(x, int) and not isinstance(x, bool)   # in Python, True is an int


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


def parse_command(text: str) -> tuple[dict | None, str | None]:
    """(command, None) if `text` is a valid command, else (None, why not)."""
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        return None, f"message is over {MAX_TEXT} bytes or not text"
    msg = _load(text)
    if msg is None:
        return None, "not a JSON object"
    if msg.get("type") != "command":
        return None, f"unknown message type {str(msg.get('type'))[:20]!r}"
    if not _valid_request_id(msg.get("request_id")):
        return None, f"request_id must be a string of 1-{MAX_REQUEST_ID} characters"
    if not _is_int(msg.get("drone_id")):
        return None, "drone_id must be a whole number"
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
    action = msg["action"] if msg.get("action") in ACTIONS else ""
    return json.dumps(command_result(msg["request_id"], drone_id, action, "bad_request", error),
                      separators=(",", ":"))
