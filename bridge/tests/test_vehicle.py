import pytest

from skylink_bridge.vehicle import VehicleState
from tests.helpers import frame, mavlink


def hb(base_mode=81, custom_mode=0):
    return mavlink.MAVLink_heartbeat_message(2, 3, base_mode, custom_mode, 3, 3)


def test_heartbeat_sets_mode_and_armed():
    s = VehicleState(sysid=1)
    assert s.apply(frame(hb(81)), now=1.0)
    assert s.mode == "STABILIZE"
    assert s.armed is False
    s.apply(frame(hb(81 + 128)), now=2.0)
    assert s.armed is True


def test_global_position_converts_units():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_global_position_int_message(
        0, -353632610, 1491652300, 596500, 12500, 0, 0, 0, 9000)), now=1.0)
    assert s.lat == pytest.approx(-35.363261)
    assert s.lon == pytest.approx(149.16523)
    assert s.alt_m == 12.5
    assert s.heading_deg == 90.0


def test_unknown_heading_and_battery_are_none():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_global_position_int_message(
        0, 0, 0, 0, 0, 0, 0, 0, 65535)), now=1.0)
    assert s.heading_deg is None
    s.apply(frame(mavlink.MAVLink_sys_status_message(
        0, 0, 0, 0, 12600, -1, -1, 0, 0, 0, 0, 0, 0)), now=1.0)
    assert s.battery_pct is None
    assert s.battery_v == pytest.approx(12.6)


def test_attitude_radians_to_degrees():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_attitude_message(0, 0.5236, 0, 0, 0, 0, 0)), now=1.0)
    assert s.roll_deg == pytest.approx(30.0, abs=0.01)


def test_gps_and_vfr_hud():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_gps_raw_int_message(
        0, 3, 0, 0, 0, 0, 0, 0, 0, 10)), now=1.0)
    assert s.gps_fix == 3
    assert s.sats == 10
    s.apply(frame(mavlink.MAVLink_vfr_hud_message(0, 4.2, 0, 0, 0, -0.5)), now=1.0)
    assert s.groundspeed_ms == pytest.approx(4.2)
    assert s.climb_ms == pytest.approx(-0.5)


def test_ignores_other_components():
    s = VehicleState(sysid=1)
    assert s.apply(frame(hb(), compid=190), now=1.0) is False
    assert s.mode is None


def test_records_message_times():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_attitude_message(0, 0, 0, 0, 0, 0, 0)), now=5.0)
    assert s.msg_times["ATTITUDE"] == 5.0


def test_heartbeat_sets_type_and_system_status():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_heartbeat_message(2, 3, 81, 0, 3, 3)), now=1.0)
    assert s.vehicle_type == "QUADROTOR"
    assert s.system_status == "STANDBY"


def test_not_finite_floats_are_unknown():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_attitude_message(0, float("nan"), 0.1, float("inf"), 0, 0, 0)), now=1.0)
    s.apply(frame(mavlink.MAVLink_vfr_hud_message(float("nan"), float("nan"), 0, 0, 0, float("inf"))), now=1.0)
    assert s.roll_deg is None and s.yaw_deg is None and s.pitch_deg is not None
    assert s.groundspeed_ms is None and s.climb_ms is None


@pytest.mark.parametrize("value, name", [(1, "ON_GROUND"), (2, "IN_AIR"), (3, "TAKEOFF"),
                                         (4, "LANDING"), (0, None)])
def test_extended_sys_state_sets_landed_state(value, name):
    s = VehicleState(sysid=1)
    s.landed_state = "IN_AIR"
    assert s.apply(frame(mavlink.MAVLink_extended_sys_state_message(0, value)), now=1.0)
    assert s.landed_state == name          # 0 = UNDEFINED: the drone doesn't know -> unknown


def test_mission_current_sets_mission_seq():
    s = VehicleState(sysid=1)
    s.apply(frame(mavlink.MAVLink_mission_current_message(3)), now=1.0)
    assert s.mission_seq == 3
