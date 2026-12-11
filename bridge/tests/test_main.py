import json

from skylink_bridge.events import EventDetector
from skylink_bridge.main import handle_message, tick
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

    routes: dict = {}

    def route_version(self, drone_id):
        return self.routes.get(drone_id, (0, None))[0]

    def publish_route(self, drone_id, version, text):
        self.routes = {**self.routes, drone_id: (version, json.loads(text))}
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


def command(drone_id=2, action="arm", request_id="r1"):
    return {"type": "command", "request_id": request_id, "drone_id": drone_id, "action": action}


def test_unknown_drone_answers_unknown_drone():
    links, hub = [FakeLink(5760, VehicleState(sysid=2)), FakeLink(5770, None)], FakeHub()
    handle_message(links, hub, command(drone_id=9), client_id=4, now=1.0)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "r1", "drone_id": 9,
                               "action": "arm", "result": "unknown_drone",
                               "text": "no drone 9"})]
    assert links[0].sent == []


def test_command_goes_to_the_right_drone():
    links, hub = [FakeLink(5760, VehicleState(sysid=1)),
                  FakeLink(5770, VehicleState(sysid=2, landed_state="ON_GROUND"))], FakeHub()
    handle_message(links, hub, command(drone_id=2), client_id=4, now=1.0)
    assert links[0].sent == []
    assert links[1].sent == [(176, [1, 4, 0, 0, 0, 0, 0])]   # arm starts with GUIDED


def test_tick_delivers_result_to_sender_and_event_to_all():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_message([link], hub, command(), client_id=4, now=1.0)
    link.command_results += link.commands.on_ack(176, 0, now=1.1) + link.commands.on_ack(400, 0, now=1.2)
    tick([link], [EventDetector()], [0], hub, now=1.2, ts_ms=1200)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "r1", "drone_id": 2,
                               "action": "arm", "result": "accepted", "text": ""})]
    assert hub.messages == [{"type": "event", "ts": 1200, "drone_id": 2, "kind": "command",
                             "severity": "info", "text": "arm (client #4): accepted"}]
    assert link.command_results == []


def test_superseded_and_timeout_both_reach_their_clients():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_message([link], hub, command(action="takeoff", request_id="a"), client_id=1, now=1.0)
    handle_message([link], hub, command(action="land", request_id="b"), client_id=2, now=1.1)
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
            handle_message([link], hub, command(action=action), client_id=4, now=1.0)
            assert link.sent == []                            # no mode change, nothing sent
            assert link.command_results == [{
                "request_id": "r1", "client_id": 4, "action": action, "result": "refused",
                "text": "drone is not on the ground" if landed else "drone hasn't said it is on the ground"}]


def test_bridge_refusal_does_not_cancel_the_pending_command():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="IN_AIR")), FakeHub()
    handle_message([link], hub, command(action="rtl", request_id="a"), client_id=1, now=1.0)
    handle_message([link], hub, command(action="arm", request_id="b"), client_id=2, now=1.1)
    assert link.commands.pending.request_id == "a"            # RTL keeps going
    assert [r["request_id"] for r in link.command_results] == ["b"]


def test_arm_on_the_ground_goes_out():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="ON_GROUND")), FakeHub()
    handle_message([link], hub, command(action="arm"), client_id=4, now=1.0)
    assert link.sent == [(176, [1, 4, 0, 0, 0, 0, 0])]


# --- Lesson 7: routes, start, resume -------------------------------------------

WPS = [{"lat": -35.3601, "lon": 149.1601, "alt_m": 15.0}, {"lat": -35.3602, "lon": 149.1602, "alt_m": 15.0}]


def drone(**state):
    base = {"sysid": 2, "landed_state": "ON_GROUND", "mode": "GUIDED", "lat": -35.36, "lon": 149.16}
    return FakeLink(5760, VehicleState(**{**base, **state}))


def upload(request_id="u1"):
    return {"type": "upload_route", "request_id": request_id, "drone_id": 2,
            "action": "upload_route", "waypoints": WPS}


def with_route(link):
    link.mission.route, link.mission.route_version = WPS, 1
    return link


def test_start_without_a_route_is_refused():
    link, hub = drone(), FakeHub()
    handle_message([link], hub, command(action="start"), client_id=4, now=1.0)
    assert link.sent == []
    assert link.command_results == [{"request_id": "r1", "client_id": 4, "action": "start",
                                     "result": "refused", "text": "no route on this drone: upload one first"}]


def test_start_on_the_ground_with_a_route_goes_out():
    link, hub = with_route(drone()), FakeHub()
    handle_message([link], hub, command(action="start"), client_id=4, now=1.0)
    assert link.sent == [(176, [1, 4, 0, 0, 0, 0, 0])]       # GUIDED first


def test_start_in_the_air_is_refused():
    link, hub = with_route(drone(landed_state="IN_AIR")), FakeHub()
    handle_message([link], hub, command(action="start"), client_id=4, now=1.0)
    assert link.command_results[0]["text"] == "drone is not on the ground"


def test_resume_on_the_ground_is_refused():
    link, hub = with_route(drone()), FakeHub()
    handle_message([link], hub, command(action="resume"), client_id=4, now=1.0)
    assert link.sent == []
    assert link.command_results[0]["text"] == "drone is on the ground: use Start"


def test_resume_in_the_air_with_a_route_goes_out():
    link, hub = with_route(drone(landed_state="IN_AIR", mode="GUIDED")), FakeHub()
    handle_message([link], hub, command(action="resume"), client_id=4, now=1.0)
    assert link.sent == [(176, [1, 3, 0, 0, 0, 0, 0])]       # AUTO


def test_upload_on_the_ground_starts_the_handshake():
    link, hub = drone(), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.count_sent == [4]                            # home + take off + 2 points


def test_upload_while_holding_in_the_air_is_allowed():
    link, hub = drone(landed_state="IN_AIR", mode="GUIDED"), FakeHub()   # Hold = GUIDED
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.count_sent == [4]


def test_upload_in_other_air_modes_or_during_takeoff_is_refused():
    for landed, mode in (("IN_AIR", "LOITER"), ("IN_AIR", "RTL"), ("TAKEOFF", "GUIDED"), ("LANDING", "GUIDED")):
        link, hub = drone(landed_state=landed, mode=mode), FakeHub()
        handle_message([link], hub, upload(), client_id=4, now=1.0)
        assert link.count_sent == [], (landed, mode)


def test_upload_while_flying_auto_is_refused():
    link, hub = drone(landed_state="IN_AIR", mode="AUTO"), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.count_sent == []
    assert link.command_results == [{"request_id": "u1", "client_id": 4, "action": "upload_route",
                                     "result": "refused",
                                     "text": "routes change only on the ground or while holding"}]


def test_upload_without_gps_is_refused():
    for lat, lon in ((None, None), (0.0, 0.0)):
        link, hub = drone(lat=lat, lon=lon), FakeHub()
        handle_message([link], hub, upload(), client_id=4, now=1.0)
        assert link.count_sent == []
        assert link.command_results[0]["text"] == "drone has no GPS position yet"


def test_upload_to_an_unknown_drone():
    hub = FakeHub()
    handle_message([drone()], hub, {**upload(), "drone_id": 9}, client_id=4, now=1.0)
    assert hub.direct[0][1]["result"] == "unknown_drone"
    assert hub.direct[0][1]["action"] == "upload_route"


def test_accepted_upload_publishes_the_route_once():
    link, hub = drone(), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    link.command_results += link.mission.on_ack(0, now=1.1)
    for t in (1.2, 1.4):
        tick([link], [EventDetector()], [0], hub, now=t, ts_ms=int(t * 1000))
    routes = [m for m in hub.messages if m["type"] == "route"]
    assert routes == [{"type": "route", "drone_id": 2, "waypoints": WPS}]
    assert hub.direct == [(4, {"type": "command_result", "request_id": "u1", "drone_id": 2,
                               "action": "upload_route", "result": "accepted", "text": ""})]


def test_failed_upload_publishes_an_unknown_route():
    link, hub = with_route(drone()), FakeHub()
    tick([link], [EventDetector()], [0], hub, now=1.0, ts_ms=1000)    # route v1 published
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    link.command_results += link.mission.on_ack(14, now=1.1)          # DENIED
    tick([link], [EventDetector()], [0], hub, now=1.2, ts_ms=1200)
    routes = [m["waypoints"] for m in hub.messages if m["type"] == "route"]
    assert routes == [WPS, None]


def test_upload_timeout_reaches_the_sender():
    link, hub = drone(), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    for t in (3.0, 5.0, 7.0, 9.5):
        tick([link], [EventDetector()], [0], hub, now=t, ts_ms=int(t * 1000))
    assert [(c, m["result"]) for c, m in hub.direct] == [(4, "no_answer")]


# --- review fix I1: Start/Resume and an upload never overlap --------------------

def test_start_or_resume_while_an_upload_runs_is_refused():
    for landed, action in (("ON_GROUND", "start"), ("IN_AIR", "resume")):
        link, hub = with_route(drone(landed_state=landed)), FakeHub()
        handle_message([link], hub, upload(), client_id=4, now=1.0)        # re-upload under way
        handle_message([link], hub, command(action=action), client_id=4, now=1.2)
        assert link.sent == []
        assert link.command_results[-1]["text"] == "route upload in progress: wait for it"


def test_upload_while_start_or_resume_runs_is_refused():
    for landed, action in (("ON_GROUND", "start"), ("IN_AIR", "resume")):
        link, hub = with_route(drone(landed_state=landed)), FakeHub()
        handle_message([link], hub, command(action=action), client_id=4, now=1.0)
        handle_message([link], hub, upload(), client_id=4, now=1.2)
        assert link.count_sent == []
        assert link.command_results[-1]["text"] == f"{action} is running: wait for it"


def test_upload_while_taking_off_in_auto_is_refused():
    """Start is done, AUTO accepted, but the drone still says ON_GROUND for ~1 s."""
    link, hub = with_route(drone(mode="AUTO", armed=True)), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.count_sent == []
    assert link.command_results[-1]["text"] == "drone is flying its route: Hold first"


def test_upload_on_the_ground_in_auto_but_disarmed_is_allowed():
    """A route that ended with a landing leaves the drone in AUTO, disarmed: safe."""
    link, hub = drone(mode="AUTO", armed=False), FakeHub()
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.count_sent == [4]


def test_upload_to_a_drone_with_link_down_is_refused_and_keeps_the_route():
    """Refuse at once: waiting 6 s for no_answer would also wipe the route we know."""
    link, hub = with_route(drone()), FakeHub()
    link.receiving = False
    handle_message([link], hub, upload(), client_id=4, now=1.0)
    assert link.command_results[-1]["text"] == "link is down"
    assert link.count_sent == []
    assert link.mission.route == WPS


# --- chaos (Lesson 10) ------------------------------------------------------
def chaos_msg(drone_id=2, drop_percent=30, cut_s=10.0):
    return {"type": "chaos", "request_id": "c1", "drone_id": drone_id, "action": "chaos",
            "drop_percent": drop_percent, "cut_s": cut_s}


def test_chaos_is_applied_and_answered_by_the_tick():
    link, hub = FakeLink(5760, VehicleState(sysid=2)), FakeHub()
    handle_message([link], hub, chaos_msg(), client_id=4, now=5.0)
    assert (link.chaos.drop_percent, link.chaos.cut_until) == (30, 15.0)
    assert link.command_results == [{"request_id": "c1", "client_id": 4, "action": "chaos",
                                     "result": "accepted",
                                     "text": "dropping 30 % of packets, cut for 10 s"}]
    assert link.sent == []                       # nothing goes to the drone
    tick([link], [EventDetector()], [0], hub, now=5.1, ts_ms=1)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "c1", "drone_id": 2,
                               "action": "chaos", "result": "accepted",
                               "text": "dropping 30 % of packets, cut for 10 s"})]
    assert [m["kind"] for m in hub.messages if m["type"] == "event"] == ["command"]


def test_chaos_off_says_off():
    link, hub = FakeLink(5760, VehicleState(sysid=2)), FakeHub()
    handle_message([link], hub, chaos_msg(drop_percent=0, cut_s=0.0), client_id=4, now=5.0)
    assert link.command_results[-1]["text"] == "off"


def test_chaos_to_an_unknown_drone():
    link, hub = FakeLink(5760, VehicleState(sysid=2)), FakeHub()
    handle_message([link], hub, chaos_msg(drone_id=9), client_id=4, now=5.0)
    assert hub.direct == [(4, {"type": "command_result", "request_id": "c1", "drone_id": 9,
                               "action": "chaos", "result": "unknown_drone", "text": "no drone 9"})]
    assert link.chaos.drop_percent == 0 and link.command_results == []


def test_chaos_is_allowed_while_the_link_is_down_or_flying():
    link, hub = FakeLink(5760, VehicleState(sysid=2, landed_state="IN_AIR", mode="AUTO", armed=True)), FakeHub()
    link.receiving = link.connected = False
    handle_message([link], hub, chaos_msg(), client_id=4, now=5.0)
    assert link.command_results[-1]["result"] == "accepted"
    assert link.chaos.drop_percent == 30
