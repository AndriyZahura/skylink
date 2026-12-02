"""WebSocket side of the bridge: who is connected, and what they get.

Sending uses websockets' broadcast(), which never waits on a slow client, so the
others don't slow down. A slow client's messages queue up in its own buffer until
the ping timeout (about 40 s) closes it.
"""
from __future__ import annotations

from websockets.asyncio.server import ServerConnection, broadcast
from websockets.exceptions import ConnectionClosed


class Hub:
    def __init__(self) -> None:
        self.clients: set[ServerConnection] = set()
        self.latest: dict[int, str] = {}   # drone_id -> last encoded snapshot

    async def handler(self, ws: ServerConnection) -> None:
        # A late client must see every drone now, not after the next tick.
        # No await between joining and the catch-up send, so no newer snapshot
        # can slip in first and make a drone's seq go backwards.
        self.clients.add(ws)
        for text in self.latest.values():
            broadcast([ws], text)
        try:
            async for _ in ws:   # client -> bridge messages: ignored until Lesson 6
                pass
        except ConnectionClosed:   # e.g. Ctrl-C in the client: no close frame. Normal.
            pass
        finally:
            self.clients.discard(ws)

    def publish_snapshot(self, drone_id: int, text: str) -> None:
        self.latest[drone_id] = text
        self.publish(text)

    def publish(self, text: str) -> None:
        broadcast(self.clients, text)
