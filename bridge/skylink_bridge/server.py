"""WebSocket side of the bridge: who is connected, what they get, what they send.

Sending uses websockets' broadcast(), which never waits on a slow client, so the
others don't slow down. A slow client's messages queue up in its own buffer until
the ping timeout (about 40 s) closes it.

Who may connect: the bridge listens on 127.0.0.1 only, but any web page open in
your browser can still open ws://127.0.0.1:8765. The browser always says which
page is asking (the Origin header), so we accept only our dashboard. Tools like
ws-client send no Origin and are allowed: they already run on this computer.
"""
from __future__ import annotations

import json
import os
import sys
from typing import Callable

from websockets.asyncio.server import ServerConnection, broadcast
from websockets.exceptions import ConnectionClosed

from skylink_bridge.intake import bad_request_reply, command_result, parse_message

DASHBOARD_ORIGINS = ["http://127.0.0.1:5173", "http://localhost:5173"]


def allowed_origins() -> list[str | None]:
    """Dashboard origins + SKYLINK_ORIGINS (comma list) + None (no Origin header)."""
    extra = [o.strip() for o in os.environ.get("SKYLINK_ORIGINS", "").split(",") if o.strip()]
    return [*DASHBOARD_ORIGINS, *extra, None]


class Hub:
    def __init__(self, on_message: Callable[[dict, int], None] | None = None,
                 recorder=None) -> None:
        self.recorder = recorder   # Lesson 11: gets every message sent to all screens
        self.record_error: str | None = None   # set when recording failed and was switched off
        self.clients: set[ServerConnection] = set()
        self.by_id: dict[int, ServerConnection] = {}   # client_id -> connection
        self.latest: dict[int, str] = {}   # drone_id -> last encoded snapshot
        self.routes: dict[int, tuple[int, str]] = {}   # drone_id -> (route version, encoded route)
        self.on_message = on_message
        self._next_id = 1

    async def handler(self, ws: ServerConnection) -> None:
        # A late client must see every drone now, not after the next tick.
        # No await between joining and the catch-up send, so no newer snapshot
        # can slip in first and make a drone's seq go backwards.
        client_id, self._next_id = self._next_id, self._next_id + 1
        self.clients.add(ws)
        self.by_id[client_id] = ws
        for text in self.latest.values():
            broadcast([ws], text)
        for _, text in self.routes.values():   # routes already flying (page reload, 2nd screen)
            broadcast([ws], text)
        try:
            async for text in ws:
                self._on_message(text, client_id)
        except ConnectionClosed:   # e.g. Ctrl-C in the client: no close frame. Normal.
            pass
        finally:
            self.clients.discard(ws)
            self.by_id.pop(client_id, None)

    def _on_message(self, text, client_id: int) -> None:
        command, error = parse_message(text)
        if error is not None:
            reply = bad_request_reply(text, error)
            if reply is not None:
                self.send_to(client_id, reply)
            return
        if self.on_message is None:
            return
        try:
            self.on_message(command, client_id)
        except Exception as e:  # noqa: BLE001 — a bug here must not drop the client
            print(f"client #{client_id}: command failed: {e.__class__.__name__}: {e}",
                  file=sys.stderr)
            # Never leave the asker waiting: say it failed on our side.
            self.send_to(client_id, json.dumps(command_result(
                command["request_id"], command["drone_id"], command["action"], "error",
                "bridge error"), separators=(",", ":")))

    def send_to(self, client_id: int, text: str) -> None:
        """Only to that client (if it is still connected)."""
        ws = self.by_id.get(client_id)
        if ws is not None:
            broadcast([ws], text)

    def publish_snapshot(self, drone_id: int, text: str) -> None:
        self.latest[drone_id] = text
        self.publish(text)

    def route_version(self, drone_id: int) -> int:
        """Which version of this drone's route the screens have (0 = none sent yet)."""
        return self.routes.get(drone_id, (0, ""))[0]

    def publish_route(self, drone_id: int, version: int, text: str) -> None:
        """Send a route to everyone, once per version, and keep it for late screens."""
        if self.route_version(drone_id) == version:
            return
        self.routes[drone_id] = (version, text)
        self.publish(text)

    def publish(self, text: str) -> None:
        broadcast(self.clients, text)   # the screens first: recording must never hold them up
        if self.recorder is not None:
            try:
                self.recorder.write(text)
            except OSError as e:   # disk full, folder gone: stop recording, keep the bridge
                self.record_error = f"{e.__class__.__name__}: {e}"
                self.recorder = None
