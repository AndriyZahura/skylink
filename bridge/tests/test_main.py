import json

from skylink_bridge.events import EventDetector
from skylink_bridge.main import tick
from skylink_bridge.vehicle import VehicleState
from tests.fakes import FakeLink


class FakeHub:
    def __init__(self):
        self.snapshots, self.messages = [], []

    def publish_snapshot(self, drone_id, text):
        self.snapshots.append((drone_id, json.loads(text)))

    def publish(self, text):
        self.messages.append(json.loads(text))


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
