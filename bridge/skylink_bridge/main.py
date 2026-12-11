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
from pathlib import Path

from websockets.asyncio.server import serve

from skylink_bridge.events import EventDetector
from skylink_bridge.intake import CHAOS, UPLOAD, command_result
from skylink_bridge.link import VehicleLink
from skylink_bridge.recorder import Recorder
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


def handle_message(links, hub, msg: dict, client_id: int, now: float) -> None:
    """A checked `command`, `upload_route` or `chaos` from client `client_id`: hand it to that drone."""
    link = next((l for l in links if l.state is not None and l.state.sysid == msg["drone_id"]), None)
    if link is None:
        hub.send_to(client_id, encode(command_result(
            msg["request_id"], msg["drone_id"], msg["action"], "unknown_drone",
            f"no drone {msg['drone_id']}")))
        return
    if msg["type"] == CHAOS:
        # The switch lives in the bridge, not in the drone: allowed in any state, link down too.
        link.chaos.set(msg["drop_percent"], msg["cut_s"], now)
        link.command_results.append({"request_id": msg["request_id"], "client_id": client_id,
                                     "action": CHAOS, "result": "accepted",
                                     "text": link.chaos.describe(now)})
        return
    refusal = _upload_check(link) if msg["type"] == UPLOAD else _check(link, msg["action"])
    if refusal is not None:   # refused here: the pending command or upload (if any) keeps going
        link.command_results.append({"request_id": msg["request_id"], "client_id": client_id,
                                     "action": msg["action"], "result": "refused", "text": refusal})
        return
    if msg["type"] == UPLOAD:
        s = link.state
        link.command_results += link.mission.start(
            msg["request_id"], client_id, msg["waypoints"], s.lat, s.lon, now)
    else:
        link.command_results += link.commands.start(msg["action"], msg["request_id"], client_id, now)


NEEDS_ROUTE = ("start", "resume")            # user, 2026-12-07: never start without knowing what
NEEDS_GROUND = ("arm", "takeoff", "start")   # all start by switching to GUIDED


def _check(link, action: str) -> str | None:
    """The bridge's own rules for a command, for every client, before ArduPilot's.
    Start/resume need a known route. Arm, take off and start switch to GUIDED first: sent to
    a flying drone (by another screen, a script) that switch alone would stop its RTL or
    landing, so they need the drone itself to say ON_GROUND (user, 2026-12-03)."""
    if action in NEEDS_ROUTE and link.mission.route is None:
        return "no route on this drone: upload one first"
    if action in NEEDS_ROUTE and link.mission.pending is not None:
        # The drone rewrites its mission item by item: AUTO now would fly half old, half new.
        return "route upload in progress: wait for it"
    landed = link.state.landed_state
    if action in NEEDS_GROUND and landed != "ON_GROUND":
        return "drone is not on the ground" if landed else "drone hasn't said it is on the ground"
    if action == "resume" and landed in ("ON_GROUND", None):
        return "drone is on the ground: use Start" if landed else "drone hasn't said where it is"
    return None


def _upload_check(link) -> str | None:
    """Routes change only on the ground or while holding (user, spec 8.4): never under a drone
    that is flying one. Holding = GUIDED in the air (Hold, user 2026-12-07); not TAKEOFF,
    which is GUIDED too for a moment during Start. And item 0 needs a real position.
    A drone we don't hear from is refused at once (Lesson 8)."""
    s = link.state
    if not link.receiving:   # it would only time out, and a failed upload forgets the route we know
        return "link is down"
    pending = link.commands.pending
    if pending is not None and pending.action in NEEDS_ROUTE:
        return f"{pending.action} is running: wait for it"
    if s.mode == "AUTO" and s.armed:   # e.g. just started: still ON_GROUND for about a second
        return "drone is flying its route: Hold first"
    holding = s.landed_state == "IN_AIR" and s.mode == "GUIDED"
    if s.landed_state != "ON_GROUND" and not holding:
        return "routes change only on the ground or while holding"
    if s.lat is None or s.lon is None or (s.lat == 0 and s.lon == 0):
        return "drone has no GPS position yet"
    return None


def route_message(drone_id: int, waypoints: list[dict] | None) -> dict:
    return {"type": "route", "drone_id": drone_id, "waypoints": waypoints}


COMMAND_SEVERITY = {"accepted": "info", "superseded": "info"}   # anything else: warning


def _deliver_command_results(link, hub, now: float, ts_ms: int) -> None:
    results = (link.command_results + link.commands.check_timeouts(now)
               + link.mission.check_timeouts(now))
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
            m = link.mission
            if m.route_version and hub.route_version(snap["drone_id"]) != m.route_version:
                hub.publish_route(snap["drone_id"], m.route_version,
                                  encode(route_message(snap["drone_id"], m.route)))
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
              f"{len(hub.clients)} clients (Ctrl-C to stop)")
        if hub.recorder is not None:
            print(f"RECORDING to {hub.recorder.folder}")
        elif hub.record_error is not None:
            print(f"RECORDING FAILED, stopped: {hub.record_error}")
        print()
        print(render_table(links, time.monotonic()))
        sys.stdout.flush()
        await asyncio.sleep(TABLE_S)


def start_recorder(record_dir: str | None) -> Recorder | None:
    """SKYLINK_RECORD=<folder>: record this run into <folder>/<date-time>/ (Lesson 11)."""
    if not record_dir:
        return None
    return Recorder(Path(record_dir) / time.strftime("%Y%m%d-%H%M%S"))


async def run(ports: list[int], ws_port: int, record_dir: str | None = None) -> None:
    recorder = start_recorder(record_dir)
    links = [VehicleLink(p, tlog_path=recorder.tlog_path(p) if recorder else None) for p in ports]
    hub = Hub(on_message=lambda msg, client_id:
              handle_message(links, hub, msg, client_id, time.monotonic()),
              recorder=recorder)
    try:
        async with serve(hub.handler, WS_HOST, ws_port, origins=allowed_origins()):
            await asyncio.gather(_poll_loop(links), _tick_loop(links, hub),
                                 _table_loop(links, hub, ws_port))
    finally:
        for link in links:
            link.close()
        if recorder is not None:
            recorder.close()


def main() -> None:
    ports = parse_ports(os.environ.get("SKYLINK_PORTS", DEFAULT_PORTS))
    ws_port = int(os.environ.get("SKYLINK_WS_PORT", DEFAULT_WS_PORT))
    try:
        asyncio.run(run(ports, ws_port, os.environ.get("SKYLINK_RECORD")))
    except KeyboardInterrupt:
        pass
    except OSError as e:
        if e.errno != errno.EADDRINUSE:
            raise
        print(f"port {ws_port} is busy (another bridge running?)", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
