from skylink_bridge.mission import (
    FIRST_WP_SEQ, STEP_TIMEOUT_S, TAKEOFF_SEQ, UPLOAD_TIMEOUT_S, MissionUpload, mission_items, route_index,
)

HOME = (-35.36, 149.16)
WPS = [{"lat": -35.3601, "lon": 149.1601, "alt_m": 15.0},
       {"lat": -35.3602, "lon": 149.1602, "alt_m": 20.0}]


def upload(flying=False):
    sent = []   # ("count", n), ("item", seq) or ("current", seq)
    u = MissionUpload(lambda n: sent.append(("count", n)), lambda item: sent.append(("item", item.seq)),
                      lambda seq: sent.append(("current", seq)), lambda: flying)
    return u, sent


def only(results):
    assert len(results) == 1
    return results[0]


class FakeDrone:
    """Answers like ArduPilot: asks for item 0, 1, 2... one at a time, then ACKs.
    `drop` = item numbers lost on the radio the first time they are sent."""

    def __init__(self, u, sent, drop=()):
        self.u, self.sent, self.drop = u, sent, set(drop)
        self.seen = 0   # how many entries of `sent` we already looked at

    def run(self, now: float, count: int) -> list[dict]:
        results = []
        want = 0
        results += self.u.on_request(want, now)
        while True:
            new, self.seen = self.sent[self.seen:], len(self.sent)
            got = [seq for kind, seq in new if kind == "item"]
            if want in got and want not in self.drop:
                want += 1
                if want == count:
                    return results + self.u.on_ack(0, now)
            else:
                self.drop.discard(want)   # lost once; our own timeout asks again
            now += 0.1
            results += self.u.on_request(want, now)


# --- the items we send ----------------------------------------------------

def test_items_layout():
    items = mission_items(WPS, *HOME)
    assert [i.seq for i in items] == [0, 1, 2, 3]
    home, takeoff, a, b = items
    assert (home.frame, home.command, home.x, home.y, home.z) == (0, 16, round(HOME[0] * 1e7), round(HOME[1] * 1e7), 0)
    assert (takeoff.frame, takeoff.command, takeoff.z) == (6, 22, 10)
    assert (a.frame, a.command, a.x, a.y, a.z) == (6, 16, round(WPS[0]["lat"] * 1e7), round(WPS[0]["lon"] * 1e7), 15.0)
    assert (b.seq, b.z) == (FIRST_WP_SEQ + 1, 20.0)


def test_route_index():
    assert route_index(2, WPS) == 0
    assert route_index(3, WPS) == 1
    assert route_index(1, WPS) is None          # the takeoff item
    assert route_index(4, WPS) is None          # past the route
    assert route_index(2, None) is None         # no known route
    assert route_index(None, WPS) is None       # drone hasn't said


# --- the handshake --------------------------------------------------------

def test_happy_upload_with_fake_drone():
    u, sent = upload()
    assert u.start("r1", 7, WPS, *HOME, now=0.0) == []
    assert sent == [("count", 4)]
    r = only(FakeDrone(u, sent).run(0.1, 4))
    assert r == {"request_id": "r1", "client_id": 7, "action": "upload_route", "result": "accepted", "text": ""}
    assert u.route == WPS
    assert u.route_version == 1
    assert u.pending is None


def test_drone_pulls_items_out_of_order_and_again():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    for seq in (0, 1, 1, 2, 3):                  # item 1 asked twice
        assert u.on_request(seq, now=0.1) == []
    assert [s for k, s in sent if k == "item"] == [0, 1, 1, 2, 3]
    assert only(u.on_ack(0, now=0.2))["result"] == "accepted"


def test_lost_item_is_re_requested():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    r = only(FakeDrone(u, sent, drop={2}).run(0.1, 4))
    assert r["result"] == "accepted"
    assert [s for k, s in sent if k == "item"].count(2) == 2


def test_silence_resends_count_then_last_item():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    assert u.check_timeouts(STEP_TIMEOUT_S - 0.1) == []
    assert u.check_timeouts(STEP_TIMEOUT_S + 0.1) == []
    assert sent == [("count", 4), ("count", 4)]      # nobody asked yet: say the count again
    u.on_request(0, now=2.0)
    u.on_request(1, now=2.1)
    u.check_timeouts(2.1 + STEP_TIMEOUT_S + 0.1)
    assert sent[-1] == ("item", 1)                   # the last thing we sent, again


def test_three_resends_give_no_answer_and_unknown_route():
    u, sent = upload()
    u.start("old", 1, WPS, *HOME, now=0.0)
    FakeDrone(u, sent).run(0.1, 4)
    assert u.route == WPS
    u.start("r2", 1, WPS, *HOME, now=10.0)
    u.on_request(0, now=10.1)
    u.on_request(1, now=10.2)
    u.on_request(2, now=10.3)
    results, t = [], 10.3
    for _ in range(4):
        t += STEP_TIMEOUT_S + 0.01
        results += u.check_timeouts(t)
    r = only(results)
    assert (r["request_id"], r["result"]) == ("r2", "no_answer")
    assert r["text"] == "drone stopped asking after point 1 of 2"
    assert u.route is None                           # we no longer know what the drone holds
    assert u.route_version == 2


def test_whole_upload_capped():
    u, _ = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    results, t = [], 0.0
    while t < UPLOAD_TIMEOUT_S + 1:
        t += 0.5
        results += u.on_request(0, now=t)            # keeps asking for item 0, never finishes
        results += u.check_timeouts(t)
    r = only(results)
    assert r["result"] == "no_answer"
    assert r["text"] == f"upload took over {UPLOAD_TIMEOUT_S:.0f} s (drone asked for 0 of 2 points)"


def test_refused_ack_names_the_reason():
    u, sent = upload()
    u.start("old", 1, WPS, *HOME, now=0.0)
    FakeDrone(u, sent).run(0.1, 4)
    u.start("r2", 1, WPS, *HOME, now=5.0)
    r = only(u.on_ack(14, now=5.1))
    assert (r["result"], r["text"]) == ("refused", "MISSION_DENIED")
    assert u.route is None


def test_second_upload_while_one_runs_is_refused():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    r = only(u.start("r2", 2, WPS, *HOME, now=0.1))
    assert (r["request_id"], r["client_id"], r["result"], r["text"]) == (
        "r2", 2, "refused", "upload already in progress")
    assert u.pending.request_id == "r1"
    assert sent == [("count", 4)]


def test_ack_or_request_with_nothing_pending_is_ignored():
    u, sent = upload()
    assert u.on_ack(0, now=0.0) == []
    assert u.on_request(0, now=0.0) == []
    assert u.check_timeouts(100.0) == []
    assert sent == []
    assert u.route is None and u.route_version == 0


def test_request_out_of_range_is_ignored():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    assert u.on_request(4, now=0.1) == []
    assert u.on_request(-1, now=0.1) == []
    assert sent == [("count", 4)]


# --- Lesson 8: fixes from the Lesson 7 review ------------------------------------

def test_accepted_upload_while_flying_sets_current_to_point_1():
    """Spec 8.4: after Hold -> upload, Resume flies the NEW route from its first point.
    Without this ArduPilot keeps its old index (found live in Lesson 7)."""
    u, sent = upload(flying=True)
    u.start("r1", 1, WPS, *HOME, now=0.0)
    FakeDrone(u, sent).run(0.1, 4)
    assert sent[-1] == ("current", FIRST_WP_SEQ)


def test_accepted_upload_on_the_ground_sets_current_to_the_takeoff_item():
    """On the ground ArduPilot enters AUTO only if the current item is a take off
    ("Auto: Missing Takeoff Cmd", found live in Lesson 8). Start then climbs, then point 1."""
    u, sent = upload(flying=False)
    u.start("r1", 1, WPS, *HOME, now=0.0)
    FakeDrone(u, sent).run(0.1, 4)
    assert sent[-1] == ("current", TAKEOFF_SEQ)


def test_refused_upload_does_not_set_current():
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    u.on_ack(14, now=0.1)
    assert not [x for x in sent if x[0] == "current"]


def test_invalid_sequence_ack_is_ignored():
    """ArduPilot answers INVALID_SEQUENCE to an item it did not ask for (our resend
    crossed its next request). The upload is still fine: keep going."""
    u, sent = upload()
    u.start("r1", 1, WPS, *HOME, now=0.0)
    u.on_request(0, now=0.1)
    assert u.on_ack(13, now=0.2) == []
    assert u.pending is not None
    for seq in (1, 2, 3):
        u.on_request(seq, now=0.3)
    assert only(u.on_ack(0, now=0.4))["result"] == "accepted"


def test_no_answer_text_names_the_setup_items():
    for last, where in ((0, "the home slot"), (1, "the takeoff item"), (3, "point 2 of 2")):
        u, sent = upload()
        u.start("r1", 1, WPS, *HOME, now=0.0)
        u.on_request(last, now=0.0)
        results, t = [], 0.0
        for _ in range(4):
            t += STEP_TIMEOUT_S + 0.01
            results += u.check_timeouts(t)
        assert only(results)["text"] == f"drone stopped asking after {where}"
