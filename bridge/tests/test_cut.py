import json

from skylink_bridge.cut import cut_flight, find_flights, read_run, update_index, write_clip


def snap(drone, armed, t):
    return {"t": t, "msg": {"type": "snapshot", "drone_id": drone, "status": {"armed": armed}}}


def ev(drone, t, text="x"):
    return {"t": t, "msg": {"type": "event", "drone_id": drone, "text": text}}


def route(drone, t, n=3):
    pts = [{"lat": 1.0, "lon": 2.0, "alt_m": 20}] * n
    return {"t": t, "msg": {"type": "route", "drone_id": drone, "waypoints": pts}}


RUN = [
    route(1, 0.5),
    snap(1, False, 1.0), snap(2, False, 1.0),
    snap(1, True, 10.0), snap(2, False, 10.0),
    ev(1, 11.0, "armed"), ev(2, 11.0, "other drone"),
    snap(1, True, 50.0),
    snap(1, False, 80.0), ev(1, 80.1, "disarmed"),
    snap(1, False, 90.0),
    snap(1, True, 100.0),   # a second flight, never landed (run stopped)
    snap(1, True, 120.0),
]


def test_a_flight_is_armed_to_disarmed():
    assert find_flights(RUN, 1) == [(10.0, 80.0), (100.0, 120.0)]
    assert find_flights(RUN, 2) == []


def test_clip_has_only_that_drone_with_padding_and_starts_at_zero():
    clip = cut_flight(RUN, 1, 10.0, 80.0, pad_s=3.0)
    assert [c["t"] for c in clip] == [0.0, 3.0, 4.0, 43.0, 73.0, 73.1]
    assert all(c["msg"]["drone_id"] == 1 for c in clip)
    assert clip[0]["msg"]["type"] == "route"   # the drone's route, from before the window


def test_route_before_the_window_is_kept_once_at_zero():
    clip = cut_flight(RUN, 1, 10.0, 80.0, pad_s=3.0)
    assert sum(c["msg"]["type"] == "route" for c in clip) == 1


def test_no_route_before_the_window_means_none_added():
    clip = cut_flight(RUN, 2, 10.0, 11.0, pad_s=0.0)
    assert [c["msg"]["type"] for c in clip] == ["snapshot", "event"]


def test_pad_never_goes_before_the_run_start():
    clip = cut_flight([snap(1, True, 1.0), snap(1, False, 2.0)], 1, 1.0, 2.0, pad_s=3.0)
    assert [c["t"] for c in clip] == [1.0, 2.0]   # window starts at 0, not at -2


def test_read_run_skips_the_header(tmp_path):
    p = tmp_path / "bridge.jsonl"
    p.write_text('{"skylink_recording":1,"started_ms":1000}\n{"t":0.5,"msg":{"type":"event","drone_id":1}}\n')
    header, entries = read_run(p)
    assert header["started_ms"] == 1000
    assert entries == [{"t": 0.5, "msg": {"type": "event", "drone_id": 1}}]


def test_write_clip_header_says_what_it_is(tmp_path):
    clip = cut_flight(RUN, 1, 10.0, 80.0, pad_s=3.0)
    entry = write_clip(tmp_path, "grid-survey", 1, clip, {"started_ms": 1000}, 7.0, "20261211-120000")
    lines = [json.loads(l) for l in (tmp_path / "grid-survey.jsonl").read_text().splitlines()]
    assert lines[0] == {"skylink_recording": 1, "name": "grid-survey", "drone_id": 1,
                        "duration_s": 73.1, "points": 3, "from_run": "20261211-120000",
                        "started_ms": 8000}
    assert lines[1:] == clip
    assert entry == {"file": "grid-survey.jsonl", "name": "grid-survey", "drone_id": 1,
                     "duration_s": 73.1, "points": 3}


def test_index_replaces_an_entry_with_the_same_file(tmp_path):
    a = {"file": "a.jsonl", "name": "a", "drone_id": 1, "duration_s": 1, "points": 2}
    b = {"file": "b.jsonl", "name": "b", "drone_id": 2, "duration_s": 1, "points": 2}
    update_index(tmp_path, [a, b])
    update_index(tmp_path, [{**a, "duration_s": 9}])
    index = json.loads((tmp_path / "index.json").read_text())
    assert index == {"recordings": [{**a, "duration_s": 9}, b]}


def test_a_new_route_sent_just_before_take_off_wins_over_an_older_one():
    run = [route(1, 0.5, n=2), snap(1, False, 5.0), route(1, 9.0, n=4), snap(1, True, 10.0),
           snap(1, False, 20.0)]
    clip = cut_flight(run, 1, 10.0, 20.0, pad_s=3.0)
    routes = [c for c in clip if c["msg"]["type"] == "route"]
    assert len(routes) == 1 and len(routes[0]["msg"]["waypoints"]) == 4
