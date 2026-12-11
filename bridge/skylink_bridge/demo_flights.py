"""Fly the demo routes for the recordings (Lesson 11). Survey/patrol shapes only.

It talks to the bridge the same way the page does: upload the route, then Start; after
the last point, RTL; done when the drone has landed and disarmed. A drone whose
battery failsafe already turned it home (the low-battery flight) is not sent RTL again.

Run (bridge running with SKYLINK_RECORD set):
  uv run fly-demo 1=grid-survey 2=perimeter-patrol 3=point-to-point
Routes are drawn around each drone's own position, in metres north / east, so every
drone flies its own patch of sky.
"""
from __future__ import annotations

import asyncio
import json
import math
import re
import sys
import time

from websockets.asyncio.client import connect

URL = "ws://127.0.0.1:8765"
EARTH_R = 6_378_137.0   # metres (WGS-84 equator radius; fine for a few hundred metres)
GOOD_FIX = {"3D", "DGPS", "RTKf", "RTK"}

# name -> [(north_m, east_m, alt_m)], from the drone's position on the ground
ROUTES: dict[str, list[tuple[float, float, float]]] = {
    # back and forth rows, like a mapping survey of a field to the west
    "grid-survey": [(0, -40, 25), (0, -120, 25), (20, -120, 25), (20, -40, 25),
                    (40, -40, 25), (40, -120, 25), (60, -120, 25), (60, -40, 25)],
    # once around a square to the east
    "perimeter-patrol": [(-40, 40, 35), (-40, 140, 35), (60, 140, 35), (60, 40, 35),
                         (-40, 40, 35)],
    # out to one far point
    "point-to-point": [(120, 60, 40), (250, 150, 40)],
    # three laps of a big square: longer than the tiny battery lasts
    "low-battery-patrol": [(n, e, 40) for _ in range(3)
                           for n, e in [(0, 100), (200, 100), (200, -100), (0, -100)]],
}

START_TRIES = 12
START_RETRY_S = 5.0
DONE_RE = re.compile(r"reached waypoint (\d+) of (\d+)")
GOING_HOME = {"RTL", "LAND", "SMART_RTL"}


def offset(lat: float, lon: float, north_m: float, east_m: float) -> tuple[float, float]:
    """Move a lat/lon by metres north/east (flat-earth: fine at these distances)."""
    dlat = math.degrees(north_m / EARTH_R)
    dlon = math.degrees(east_m / (EARTH_R * math.cos(math.radians(lat))))
    return lat + dlat, lon + dlon


def waypoints(name: str, lat: float, lon: float) -> list[dict]:
    out = []
    for north, east, alt in ROUTES[name]:
        la, lo = offset(lat, lon, north, east)
        out.append({"lat": round(la, 7), "lon": round(lo, 7), "alt_m": alt})
    return out


def last_point_reached(event: dict) -> bool:
    m = DONE_RE.search(event.get("text", ""))
    return event.get("kind") == "waypoint" and m is not None and m.group(1) == m.group(2)


class Bridge:
    """One WebSocket; keeps the newest snapshot per drone and hands out answers."""

    def __init__(self, ws) -> None:
        self.ws = ws
        self.snaps: dict[int, dict] = {}
        self.events: dict[int, list[dict]] = {}
        self.answers: dict[str, asyncio.Future] = {}
        self._n = 0

    async def read(self) -> None:
        async for text in self.ws:
            m = json.loads(text)
            if m["type"] == "snapshot":
                self.snaps[m["drone_id"]] = m
            elif m["type"] == "event":
                self.events.setdefault(m["drone_id"], []).append(m)
            elif m["type"] == "command_result":
                f = self.answers.pop(m["request_id"], None)
                if f is not None and not f.done():
                    f.set_result(m)

    async def ask(self, msg: dict, timeout: float = 90.0) -> dict:
        self._n += 1
        msg["request_id"] = f"demo-{self._n}"
        f = asyncio.get_running_loop().create_future()
        self.answers[msg["request_id"]] = f
        await self.ws.send(json.dumps(msg))
        return await asyncio.wait_for(f, timeout)

    async def wait_for(self, drone: int, check, what: str, timeout: float) -> dict:
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            s = self.snaps.get(drone)
            if s is not None and check(s):
                return s
            await asyncio.sleep(0.2)
        raise TimeoutError(f"drone {drone}: {what} (waited {timeout:.0f} s)")


def say(drone: int, text: str) -> None:
    print(f"{time.strftime('%H:%M:%S')} drone {drone}: {text}", flush=True)


async def fly(b: Bridge, drone: int, name: str) -> None:
    s = await b.wait_for(drone, lambda s: s["status"]["landed_state"] == "ON_GROUND"
                         and s["status"]["armed"] is False and s["gps"]["fix"] in GOOD_FIX
                         and s["position"]["lat"] is not None,
                         "ready on the ground with a GPS fix", 120)
    pts = waypoints(name, s["position"]["lat"], s["position"]["lon"])
    r = await b.ask({"type": "upload_route", "drone_id": drone, "waypoints": pts})
    say(drone, f"upload {name} ({len(pts)} points): {r['result']} {r.get('text', '')}")
    if r["result"] != "accepted":
        raise RuntimeError(f"drone {drone}: upload {r['result']}")
    for _ in range(START_TRIES):
        b.events[drone] = []
        r = await b.ask({"type": "command", "drone_id": drone, "action": "start"})
        say(drone, f"start: {r['result']} {r.get('text', '')}")
        if r["result"] == "accepted":
            break
        # Just after boot the autopilot refuses to arm ("Need Position Estimate"): wait, retry.
        await asyncio.sleep(START_RETRY_S)
    else:
        raise RuntimeError(f"drone {drone}: start {r['result']}")

    def done_or_home(s: dict) -> bool:
        return (s["status"]["mode"] in GOING_HOME
                or any(last_point_reached(e) for e in b.events.get(drone, [])))

    s = await b.wait_for(drone, done_or_home, "finish the route", 900)
    if s["status"]["mode"] in GOING_HOME:
        say(drone, f"already going home ({s['status']['mode']}), battery {s['battery']['pct']} %")
    else:
        r = await b.ask({"type": "command", "drone_id": drone, "action": "rtl"})
        say(drone, f"route done, rtl: {r['result']}")
    await b.wait_for(drone, lambda s: s["status"]["armed"] is False, "land and disarm", 600)
    say(drone, "landed and disarmed")


async def run(plan: list[tuple[int, str]]) -> None:
    async with connect(URL) as ws:
        b = Bridge(ws)
        reader = asyncio.create_task(b.read())
        try:
            results = await asyncio.gather(*(fly(b, d, n) for d, n in plan), return_exceptions=True)
            for (d, n), r in zip(plan, results):   # one drone failing must not stop the others
                if isinstance(r, BaseException):
                    say(d, f"{n} FAILED: {r}")
        finally:
            reader.cancel()


def main(argv: list[str] | None = None) -> None:
    args = sys.argv[1:] if argv is None else argv
    plan = []
    for a in args:
        d, _, n = a.partition("=")
        if not d.isdigit() or n not in ROUTES:
            print(f"usage: fly-demo <drone_id>=<{'|'.join(ROUTES)}> ...", file=sys.stderr)
            sys.exit(2)
        plan.append((int(d), n))
    if not plan:
        print(f"usage: fly-demo <drone_id>=<{'|'.join(ROUTES)}> ...", file=sys.stderr)
        sys.exit(2)
    asyncio.run(run(plan))


if __name__ == "__main__":
    main()
