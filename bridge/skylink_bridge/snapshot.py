"""Builds the JSON `snapshot` for one drone (shape: docs/protocol.md)."""
from __future__ import annotations

import json

from skylink_bridge.mission import route_index

# GPS_FIX_TYPE: 0 no GPS, 1 no fix, 2 2D, 3 3D, 4 DGPS, 5 RTK float, 6 RTK fixed.
GPS_FIX_NAMES = {0: "none", 1: "nofix", 2: "2D", 3: "3D", 4: "DGPS", 5: "RTKf", 6: "RTK"}


def build_snapshot(link, seq: int, now: float, ts_ms: int) -> dict | None:
    """`now` is monotonic (for ages), `ts_ms` is wall-clock ms. None until the drone is heard."""
    s = link.state
    if s is None:
        return None
    q = link.quality
    return {
        "type": "snapshot", "seq": seq, "ts": ts_ms, "drone_id": s.sysid,
        "status": {"sysid": s.sysid, "vehicle_type": s.vehicle_type, "mode": s.mode,
                   "armed": s.armed, "system_status": s.system_status,
                   "landed_state": s.landed_state},
        "position": {"lat": s.lat, "lon": s.lon, "alt_m": s.alt_m, "heading_deg": s.heading_deg,
                     "groundspeed_ms": s.groundspeed_ms, "climb_ms": s.climb_ms},
        "attitude": {"roll_deg": s.roll_deg, "pitch_deg": s.pitch_deg, "yaw_deg": s.yaw_deg},
        "battery": {"pct": s.battery_pct, "volts": s.battery_v},
        "gps": {"fix": None if s.gps_fix is None else GPS_FIX_NAMES.get(s.gps_fix, str(s.gps_fix)),
                "sats": s.sats},
        # Index into the route's points (the `route` message), not MAVLink's item number.
        "mission": {"current": route_index(s.mission_seq, link.mission.route)},
        "link": {
            "connected": link.receiving,
            # No data -> no loss number. 0 % would claim a perfect link.
            "loss_percent": q.loss_percent(now) if link.receiving else None,
            "heartbeat_age_s": q.heartbeat_age(now),
            "status": link.status,
            # The test switch (Lesson 10): so every screen can show that this link is faked bad.
            "chaos": {"drop_percent": link.chaos.drop_percent,
                      "cut_left_s": link.chaos.cut_left_s(now)},
        },
    }


def encode(msg: dict) -> str:
    """Compact JSON. NaN/Infinity raise: the browser's JSON.parse can't read them."""
    return json.dumps(msg, allow_nan=False, separators=(",", ":"))
