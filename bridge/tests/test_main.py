import json

from skylink_bridge.events import EventDetector
from skylink_bridge.main import handle_command, tick
from skylink_bridge.vehicle import VehicleState
from tests.fakes import FakeLink


class FakeHub:
    def __init__(self):
        self.snapshots, self.messages, self.direct = [], [], []

    def publish_snapshot(self, drone_id, text):
        self.snapshots.append((drone_id, json.loads(text)))

    def publish(self, text):
        self.messages.append(json.loads(text))

    def send_to(self, client_id, text):
        self.direct.append((client_id, json.loads(text)))


def test_tick_sends_one_snapshot_per_known_drone_with_per_drone_seq():
    links = [FakeLink(5760, VehicleState(sysid=1)), FakeLink(5770, None),
             FakeLink(5780, VehicleState(sysid=3))]
    detectors, seqs, hub = [EventDetector() for _ in links], [0, 0, 0], FakeHub()
    tick(links, detectors, seqs, hub, now=1.0, ts_ms=1000)
    tick(links, detectors, seqs, hub, now=1.2, ts_ms=1200)
    assert [(d, s["seq"], s["ts"]) for d, s in hub.snapshots] == [
        (1, 0, 1000), (3, 0, 1000), (1, 1, 1200), (3, 1, 1200)]


def test_tick_publishes_events():
    link = FakeLink(5760, VehicleState(sysid=1, mode="STABILIZE"))
    detectors, seqs, hub = [EventDetector()], [0], FakeHub()
    tick([link], detectors, seqs, hub, now=1.0, ts_ms=1000)
    link.state.mode = "LOITER"
    tick([link], detectors, seqs, hub, now=1.2, ts_ms=1200)
    assert [m["kind"] for m in hub.messages] == ["mode"]


def test_one_bad_drone_does_not_stop_the_others():
    bad = FakeLink(5760, VehicleState(sysid=1, roll_deg=float("nan")))   # encode() will refuse it
    good = FakeLink(5770, VehicleState(sysid=2))
    hub = FakeHub()
    tick([bad, good], [EventDetector(), EventDetector()], [0, 0], hub, now=1.0, ts_ms=1000)
    assert [d for d, _ in hub.snapshots] == [2]


def command(drone_id=2, action="arm", request_id="r1"):
    return {"type": "command", "request_id": request_id, "drone_id": drone_id, "action": action}


def test_unknown_drone_answers_unknown_drone():
    links, hub = [FakeLink(5760, VehicleState(sysid=2)), FakeLink(5770, None)], FakeHub()
    handle_command(links, hub, command(drone_id=9), client_id=4, now=1.0)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "r1", "drone_id": 9,
                               "action": "arm", "result": "unknown_drone",
                               "text": "no drone 9"})]
    assert links[0].sent == []


def test_command_goes_to_the_right_drone():
    links, hub = [FakeLink(5760, VehicleState(sysid=1)),
                  FakeLink(5770, VehicleState(sysid=2, landed_state="ON_GROUND"))], FakeHub()
    handle_command(links, hub, command(drone_id=2), client_id=4, now=1.0)
    assert links[0].sent == []
    assert links[1].sent == [(176, [1, 4, 0, 0, 0, 0, 0])]   # arm starts with GUIDED


def test_tick_delivers_result_to_sender_and_event_to_all():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_command([link], hub, command(), client_id=4, now=1.0)
    link.command_results += link.commands.on_ack(176, 0, now=1.1) + link.commands.on_ack(400, 0, now=1.2)
    tick([link], [EventDetector()], [0], hub, now=1.2, ts_ms=1200)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "r1", "drone_id": 2,
                               "action": "arm", "result": "accepted", "text": ""})]
    assert hub.messages == [{"type": "event", "ts": 1200, "drone_id": 2, "kind": "command",
                             "severity": "info", "text": "arm (client #4): accepted"}]
    assert link.command_results == []


def test_superseded_and_timeout_both_reach_their_clients():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_command([link], hub, command(action="takeoff", request_id="a"), client_id=1, now=1.0)
    handle_command([link], hub, command(action="land", request_id="b"), client_id=2, now=1.1)
    tick([link], [EventDetector()], [0], hub, now=1.2, ts_ms=1200)
    tick([link], [EventDetector()], [0], hub, now=4.2, ts_ms=4200)
    assert [(c, m["request_id"], m["result"]) for c, m in hub.direct] == [
        (1, "a", "superseded"), (2, "b", "no_answer")]
    assert [m["severity"] for m in hub.messages] == ["info", "warning"]


# --- arm / takeoff only when the drone says ON_GROUND (user, 2026-12-03) ------

def test_arm_and_takeoff_need_the_drone_on_the_ground():
    for landed in ("IN_AIR", "TAKEOFF", "LANDING", None):
        for action in ("arm", "takeoff"):
            link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state=landed)), FakeHub()
            handle_command([link], hub, command(action=action), client_id=4, now=1.0)
            assert link.sent == []                            # no mode change, nothing sent
            assert link.command_results == [{
                "request_id": "r1", "client_id": 4, "action": action, "result": "refused",
                "text": "drone is not on the ground" if landed else "drone hasn't said it is on the ground"}]


def test_bridge_refusal_does_not_cancel_the_pending_command():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="IN_AIR")), FakeHub()
    handle_command([link], hub, command(action="rtl", request_id="a"), client_id=1, now=1.0)
    handle_command([link], hub, command(action="arm", request_id="b"), client_id=2, now=1.1)
    assert link.commands.pending.request_id == "a"            # RTL keeps going
    assert [r["request_id"] for r in link.command_results] == ["b"]


def test_arm_on_the_ground_goes_out():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_command([link], hub, command(action="arm"), client_id=4, now=1.0)
    assert link.sent == [(176, [1, 4, 0, 0, 0, 0, 0])]
