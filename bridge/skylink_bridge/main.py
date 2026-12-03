"""Entry point: `uv run bridge`.

Three jobs share one asyncio loop:
- poll:  read every copter every 10 ms (non-blocking, as in Lesson 3);
- tick:  every 200 ms build a snapshot per drone, spot events, send both to all clients,
         and deliver finished commands (answer to the asker, event to everyone);
- table: every 1 s redraw the terminal table.
The WebSocket server runs in the same loop and answers clients between those jobs.
"""
from __future__ import annotations

import asyncio
import errno
import os
import sys
import time

from websockets.asyncio.server import serve

from skylink_bridge.events import EventDetector
from skylink_bridge.intake import command_result
from skylink_bridge.link import VehicleLink
from skylink_bridge.server import Hub, allowed_origins
from skylink_bridge.snapshot import build_snapshot, encode
from skylink_bridge.table import render_table

DEFAULT_PORTS = "5760,5770,5780"
DEFAULT_WS_PORT = 8765
WS_HOST = "127.0.0.1"   # localhost only: nothing on the network can reach the bridge
POLL_S = 0.01
SNAPSHOT_S = 0.2        # 5 Hz
TABLE_S = 1.0


def parse_ports(text: str) -> list[int]:
    return [int(p) for p in text.split(",") if p.strip()]


def handle_command(links, hub, cmd: dict, client_id: int, now: float) -> None:
    """A checked command from client `client_id`: hand it to that drone's tracker."""
    link = next((l for l in links if l.state is not None and l.state.sysid == cmd["drone_id"]), None)
    if link is None:
        hub.send_to(client_id, encode(command_result(
            cmd["request_id"], cmd["drone_id"], cmd["action"], "unknown_drone",
            f"no drone {cmd['drone_id']}")))
        return
    refusal = _ground_check(link, cmd["action"])
    if refusal is not None:   # refused here: the pending command (if any) keeps going
        link.command_results.append({"request_id": cmd["request_id"], "client_id": client_id,
                                     "action": cmd["action"], "result": "refused", "text": refusal})
        return
    link.command_results += link.commands.start(cmd["action"], cmd["request_id"], client_id, now)


NEEDS_GROUND = ("arm", "takeoff")   # both start by switching to GUIDED


def _ground_check(link, action: str) -> str | None:
    """Arm and take off switch to GUIDED first. Sent to a flying drone (by any client:
    another screen, a script), that switch alone would stop its RTL or landing. So the
    bridge only lets them through when the drone itself says ON_GROUND (user, 2026-12-03)."""
    if action not in NEEDS_GROUND:
        return None
    landed = link.state.landed_state
    if landed == "ON_GROUND":
        return None
    return "drone is not on the ground" if landed else "drone hasn't said it is on the ground"


COMMAND_SEVERITY = {"accepted": "info", "superseded": "info"}   # anything else: warning


def _deliver_command_results(link, hub, now: float, ts_ms: int) -> None:
    results = link.command_results + link.commands.check_timeouts(now)
    link.command_results = []
    drone_id = link.state.sysid
    for r in results:
        hub.send_to(r["client_id"], encode(command_result(
            r["request_id"], drone_id, r["action"], r["result"], r["text"])))
        text = f"{r['action']} (client #{r['client_id']}): {r['result']}"
        hub.publish(encode({"type": "event", "ts": ts_ms, "drone_id": drone_id, "kind": "command",
                            "severity": COMMAND_SEVERITY.get(r["result"], "warning"),
                            "text": f"{text} ({r['text']})" if r["text"] else text}))


def tick(links, detectors, seqs: list[int], hub, now: float, ts_ms: int) -> None:
    """One round of snapshots + events. `seqs[i]` is drone i's next sequence number."""
    for i, link in enumerate(links):
        try:
            snap = build_snapshot(link, seqs[i], now, ts_ms)
            if snap is None:          # never heard from this drone: nothing to say yet
                continue
            text = encode(snap)
            seqs[i] += 1
            hub.publish_snapshot(snap["drone_id"], text)
            for event in detectors[i].check(link, ts_ms):
                hub.publish(encode(event))
            _deliver_command_results(link, hub, now, ts_ms)
        except Exception as e:  # noqa: BLE001 — one bad drone must never stop the others
            print(f"port {link.port}: skipped this tick: {e.__class__.__name__}: {e}", file=sys.stderr)


async def _poll_loop(links) -> None:
    while True:
        now = time.monotonic()
        for link in links:
            link.poll(now)
        await asyncio.sleep(POLL_S)


async def _tick_loop(links, hub) -> None:
    detectors = [EventDetector() for _ in links]
    seqs = [0] * len(links)
    while True:
        tick(links, detectors, seqs, hub, time.monotonic(), int(time.time() * 1000))
        await asyncio.sleep(SNAPSHOT_S)


async def _table_loop(links, hub, ws_port: int) -> None:
    while True:
        sys.stdout.write("\033[2J\033[H")   # clear screen, cursor home
        print(f"skylink bridge: {len(links)} copters, ws://{WS_HOST}:{ws_port}, "
              f"{len(hub.clients)} clients (Ctrl-C to stop)\n")
        print(render_table(links, time.monotonic()))
        sys.stdout.flush()
        await asyncio.sleep(TABLE_S)


async def run(ports: list[int], ws_port: int) -> None:
    links = [VehicleLink(p) for p in ports]
    hub = Hub(on_command=lambda cmd, client_id:
              handle_command(links, hub, cmd, client_id, time.monotonic()))
    try:
        async with serve(hub.handler, WS_HOST, ws_port, origins=allowed_origins()):
            await asyncio.gather(_poll_loop(links), _tick_loop(links, hub),
                                 _table_loop(links, hub, ws_port))
    finally:
        for link in links:
            link.close()


def main() -> None:
    ports = parse_ports(os.environ.get("SKYLINK_PORTS", DEFAULT_PORTS))
    ws_port = int(os.environ.get("SKYLINK_WS_PORT", DEFAULT_WS_PORT))
    try:
        asyncio.run(run(ports, ws_port))
    except KeyboardInterrupt:
        pass
    except OSError as e:
        if e.errno != errno.EADDRINUSE:
            raise
        print(f"port {ws_port} is busy (another bridge running?)", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
