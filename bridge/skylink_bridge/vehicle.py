"""Per-drone state, built from many small MAVLink messages.

Each message type updates only its own fields. Units are converted here, once,
so the rest of the bridge (and later the browser) never sees raw MAVLink units.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field

import skylink_bridge  # noqa: F401  (sets MAVLINK20 before pymavlink loads)
from pymavlink import mavutil

AUTOPILOT_COMPONENT = 1   # MAV_COMP_ID_AUTOPILOT1
ARMED_FLAG = 128          # MAV_MODE_FLAG_SAFETY_ARMED
UNKNOWN_HEADING = 65535   # GLOBAL_POSITION_INT.hdg when not known


@dataclass
class VehicleState:
    sysid: int
    mode: str | None = None
    armed: bool | None = None
    lat: float | None = None
    lon: float | None = None
    alt_m: float | None = None          # relative to home
    heading_deg: float | None = None
    groundspeed_ms: float | None = None
    climb_ms: float | None = None
    roll_deg: float | None = None
    pitch_deg: float | None = None
    yaw_deg: float | None = None
    battery_pct: int | None = None
    battery_v: float | None = None
    gps_fix: int | None = None
    sats: int | None = None
    msg_times: dict[str, float] = field(default_factory=dict)

    def apply(self, msg, now: float) -> bool:
        """Update from one message. Ignores messages not sent by the autopilot."""
        if msg.get_srcComponent() != AUTOPILOT_COMPONENT:
            return False
        kind = msg.get_type()
        handler = _HANDLERS.get(kind)
        if handler is None:
            return False
        handler(self, msg)
        self.msg_times[kind] = now
        return True


def _heartbeat(s: VehicleState, m) -> None:
    s.mode = mavutil.mode_string_v10(m)
    s.armed = bool(m.base_mode & ARMED_FLAG)


def _global_position(s: VehicleState, m) -> None:
    s.lat = m.lat / 1e7
    s.lon = m.lon / 1e7
    s.alt_m = m.relative_alt / 1000
    s.heading_deg = None if m.hdg == UNKNOWN_HEADING else m.hdg / 100


def _sys_status(s: VehicleState, m) -> None:
    s.battery_pct = None if m.battery_remaining < 0 else m.battery_remaining
    s.battery_v = None if m.voltage_battery == 65535 else m.voltage_battery / 1000


def _attitude(s: VehicleState, m) -> None:
    s.roll_deg = math.degrees(m.roll)
    s.pitch_deg = math.degrees(m.pitch)
    s.yaw_deg = math.degrees(m.yaw)


def _gps_raw(s: VehicleState, m) -> None:
    s.gps_fix = m.fix_type
    s.sats = None if m.satellites_visible == 255 else m.satellites_visible


def _vfr_hud(s: VehicleState, m) -> None:
    s.groundspeed_ms = m.groundspeed
    s.climb_ms = m.climb


_HANDLERS = {
    "HEARTBEAT": _heartbeat,
    "GLOBAL_POSITION_INT": _global_position,
    "SYS_STATUS": _sys_status,
    "ATTITUDE": _attitude,
    "GPS_RAW_INT": _gps_raw,
    "VFR_HUD": _vfr_hud,
}
