import pytest

from skylink_bridge.snapshot import build_snapshot, encode
from skylink_bridge.vehicle import VehicleState
from tests.fakes import FakeLink, FakeQuality


def full_state():
    return VehicleState(
        sysid=2, vehicle_type="QUADROTOR", mode="STABILIZE", armed=False, system_status="STANDBY",
        landed_state="ON_GROUND", lat=-35.36, lon=149.16, alt_m=12.5, heading_deg=90.0, groundspeed_ms=4.2, climb_ms=-0.5,
        roll_deg=1.0, pitch_deg=-2.0, yaw_deg=90.0, battery_pct=87, battery_v=12.6,
        gps_fix=3, sats=10)


def test_no_state_no_snapshot():
    assert build_snapshot(FakeLink(5760, None), seq=0, now=1.0, ts_ms=1) is None


def test_full_snapshot_shape():
    link = FakeLink(5770, full_state(), FakeQuality(loss=1.5, age=0.4))
    assert build_snapshot(link, seq=7, now=10.0, ts_ms=1700000000000) == {
        "type": "snapshot", "seq": 7, "ts": 1700000000000, "drone_id": 2,
        "status": {"sysid": 2, "vehicle_type": "QUADROTOR", "mode": "STABILIZE",
                   "armed": False, "system_status": "STANDBY", "landed_state": "ON_GROUND"},
        "position": {"lat": -35.36, "lon": 149.16, "alt_m": 12.5, "heading_deg": 90.0,
                     "groundspeed_ms": 4.2, "climb_ms": -0.5},
        "attitude": {"roll_deg": 1.0, "pitch_deg": -2.0, "yaw_deg": 90.0},
        "battery": {"pct": 87, "volts": 12.6},
        "gps": {"fix": "3D", "sats": 10},
        "mission": {"current": None},
        "link": {"connected": True, "loss_percent": 1.5, "heartbeat_age_s": 0.4, "status": "ok",
                 "chaos": {"drop_percent": 0, "cut_left_s": 0.0}},
    }


def test_disconnected_keeps_values_and_nulls_loss():
    link = FakeLink(5770, full_state(), FakeQuality(loss=0.0, age=7.2),
                    connected=False, receiving=False, status="no data for 5 s, retry in 1 s")
    snap = build_snapshot(link, seq=8, now=10.0, ts_ms=1)
    assert snap["link"] == {"connected": False, "loss_percent": None, "heartbeat_age_s": 7.2,
                            "status": "no data for 5 s, retry in 1 s",
                            "chaos": {"drop_percent": 0, "cut_left_s": 0.0}}
    assert snap["position"]["lat"] == -35.36


def test_unknown_gps_fix_is_null():
    s = full_state()
    s.gps_fix = None
    assert build_snapshot(FakeLink(5770, s), seq=0, now=1.0, ts_ms=1)["gps"]["fix"] is None


def test_encode_rejects_nan():
    with pytest.raises(ValueError):
        encode({"x": float("nan")})


ROUTE = [{"lat": -35.36, "lon": 149.16, "alt_m": 15.0}, {"lat": -35.361, "lon": 149.161, "alt_m": 15.0}]


def test_mission_current_is_an_index_into_the_route():
    link = FakeLink(5770, full_state())
    link.state.mission_seq = 3
    link.mission.route = ROUTE
    assert build_snapshot(link, seq=1, now=1.0, ts_ms=1)["mission"] == {"current": 1}


def test_no_route_no_current_waypoint():
    link = FakeLink(5770, full_state())
    link.state.mission_seq = 3
    assert build_snapshot(link, seq=1, now=1.0, ts_ms=1)["mission"] == {"current": None}


def test_snapshot_carries_the_chaos_switch():
    link = FakeLink(5770, full_state())
    link.chaos.set(drop_percent=30, cut_s=10, now=5.0)
    assert build_snapshot(link, seq=0, now=7.0, ts_ms=1)["link"]["chaos"] == {
        "drop_percent": 30, "cut_left_s": 8.0}
