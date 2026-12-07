from skylink_bridge.events import EventDetector
from skylink_bridge.vehicle import VehicleState
from tests.fakes import FakeLink


def make(**state):
    return FakeLink(5760, VehicleState(sysid=1, **state))


def kinds(events):
    return [e["kind"] for e in events]


def test_no_state_is_silent():
    assert EventDetector().check(FakeLink(5760, None), ts_ms=1) == []


def test_first_sight_is_silent():
    assert EventDetector().check(make(mode="STABILIZE", armed=False), ts_ms=1) == []


def test_mode_change():
    d, link = EventDetector(), make(mode="STABILIZE")
    d.check(link, ts_ms=1)
    link.state.mode = "LOITER"
    [e] = d.check(link, ts_ms=2)
    assert e["type"] == "event" and e["kind"] == "mode" and e["severity"] == "info"
    assert e["drone_id"] == 1 and e["ts"] == 2
    assert "STABILIZE" in e["text"] and "LOITER" in e["text"]


def test_armed_and_disarmed():
    d, link = EventDetector(), make(armed=False)
    d.check(link, ts_ms=1)
    link.state.armed = True
    assert kinds(d.check(link, ts_ms=2)) == ["armed"]
    link.state.armed = False
    assert kinds(d.check(link, ts_ms=3)) == ["disarmed"]


def test_link_lost_once():
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.receiving, link.connected, link.status = False, False, "no data for 5 s, retry in 1 s"
    events = d.check(link, ts_ms=2) + d.check(link, ts_ms=3) + d.check(link, ts_ms=4)
    assert kinds(events) == ["link_lost"]
    assert events[0]["severity"] == "warning"
    assert "no data for 5 s" in events[0]["text"]


def test_link_restored_once():
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.receiving = False
    d.check(link, ts_ms=2)
    link.receiving = True
    assert kinds(d.check(link, ts_ms=3) + d.check(link, ts_ms=4)) == ["link_restored"]


def test_busy_port_is_not_restored():
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.receiving, link.connected = False, False
    d.check(link, ts_ms=2)
    link.connected = True            # TCP is up, but no data comes
    assert d.check(link, ts_ms=3) == []


def test_system_status_critical():
    d, link = EventDetector(), make(system_status="STANDBY")
    d.check(link, ts_ms=1)
    link.state.system_status = "CRITICAL"
    [e] = d.check(link, ts_ms=2)
    assert e["kind"] == "system_status" and e["severity"] == "critical"


def test_statustext_severity_and_drain():
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.statustexts = [(2, "EKF failsafe"), (6, "Arming motors")]
    events = d.check(link, ts_ms=2)
    assert [(e["kind"], e["severity"], e["text"]) for e in events] == [
        ("statustext", "critical", "EKF failsafe"), ("statustext", "info", "Arming motors")]
    assert link.statustexts == []


def test_fields_filled_after_first_sight_are_silent():
    """First message was not a HEARTBEAT: mode/armed/state arrive a tick later. No 'None → X'."""
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.state.mode, link.state.armed, link.state.system_status = "STABILIZE", False, "STANDBY"
    assert d.check(link, ts_ms=2) == []


def test_waypoint_reached_events():
    d, link = EventDetector(), make()
    d.check(link, ts_ms=1)
    link.mission.route = [{"lat": 1, "lon": 1, "alt_m": 15}, {"lat": 2, "lon": 2, "alt_m": 15}]
    link.reached = [1, 2]                   # 1 = the take off item: not a route point
    events = d.check(link, ts_ms=2)
    assert [(e["kind"], e["severity"], e["text"]) for e in events] == [
        ("waypoint", "info", "reached waypoint 1 of 2")]
    assert link.reached == []
