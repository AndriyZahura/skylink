import json

import pytest

from skylink_bridge.intake import bad_request_reply, parse_message


def cmd(**over):
    base = {"type": "command", "request_id": "r1", "drone_id": 2, "action": "arm"}
    base.update(over)
    return json.dumps(base)


def test_valid_command_parses():
    assert parse_message(cmd()) == (
        {"type": "command", "request_id": "r1", "drone_id": 2, "action": "arm"}, None)


@pytest.mark.parametrize("text", [
    "not json",
    "[1, 2]",
    "null",
    json.dumps({"type": "command", "drone_id": 2, "action": "arm"}),   # no request_id
    cmd(type="chaos"),
    cmd(drone_id=True),
    cmd(drone_id="2"),
    cmd(drone_id=2.5),
    cmd(action="fire"),
    cmd(action=None),
    cmd(request_id=""),
    cmd(request_id="x" * 65),
    cmd(request_id=7),
    cmd(pad="x" * 9000),          # over 8 KB
])
def test_bad_input_gives_an_error_never_an_exception(text):
    command, error = parse_message(text)
    assert command is None
    assert isinstance(error, str) and error


def test_bad_request_reply_answers_when_request_id_is_usable():
    reply = json.loads(bad_request_reply(cmd(action="fire"), "unknown action"))
    assert reply == {"type": "command_result", "request_id": "r1", "drone_id": 2, "action": "",
                     "result": "bad_request", "text": "unknown action"}


def test_bad_request_reply_hides_a_bad_drone_id():
    reply = json.loads(bad_request_reply(cmd(drone_id="2"), "bad drone_id"))
    assert reply["drone_id"] is None


def test_no_reply_without_a_request_id():
    assert bad_request_reply("not json", "not JSON") is None
    assert bad_request_reply(cmd(request_id="x" * 65), "bad request_id") is None


# --- Lesson 7: upload_route ---------------------------------------------------

WP = {"lat": -35.36, "lon": 149.16, "alt_m": 15}


def upload(**over):
    base = {"type": "upload_route", "request_id": "u1", "drone_id": 2, "waypoints": [WP, WP]}
    base.update(over)
    return json.dumps(base)


def test_valid_upload_parses_with_floats():
    msg, err = parse_message(upload())
    assert err is None
    assert msg == {"type": "upload_route", "request_id": "u1", "drone_id": 2, "action": "upload_route",
                   "waypoints": [{"lat": -35.36, "lon": 149.16, "alt_m": 15.0}] * 2}
    assert isinstance(msg["waypoints"][0]["alt_m"], float)


@pytest.mark.parametrize("text, error", [
    (upload(waypoints=[]), "waypoints must be a list of 1-50 points"),
    (upload(waypoints=[WP] * 51), "waypoints must be a list of 1-50 points"),
    (upload(waypoints="here"), "waypoints must be a list of 1-50 points"),
    (upload(waypoints=[{**WP, "alt_m": 1}]), "waypoint 1: alt_m must be 2-120 m"),
    (upload(waypoints=[WP, {**WP, "alt_m": 121}]), "waypoint 2: alt_m must be 2-120 m"),
    (upload(waypoints=[{**WP, "lat": 91}]), "waypoint 1: lat must be -90..90 and lon -180..180"),
    (upload(waypoints=[{**WP, "lon": -181}]), "waypoint 1: lat must be -90..90 and lon -180..180"),
    (upload(waypoints=[{**WP, "lat": True}]), "waypoint 1: lat, lon and alt_m must be numbers"),
    (upload(waypoints=[{**WP, "alt_m": "15"}]), "waypoint 1: lat, lon and alt_m must be numbers"),
    (upload(waypoints=[{"lat": -35.36, "lon": 149.16}]), "waypoint 1: lat, lon and alt_m must be numbers"),
    (upload(waypoints=[5]), "waypoint 1: lat, lon and alt_m must be numbers"),
    (upload(waypoints=[{**WP, "lat": 0, "lon": 0}]), "waypoint 1: 0,0 is not a real position"),
    (upload().replace("-35.36", "NaN", 1), "waypoint 1: lat, lon and alt_m must be numbers"),
    (upload(drone_id="2"), "drone_id must be a whole number"),
])
def test_bad_upload_is_explained(text, error):
    assert parse_message(text) == (None, error)


def test_size_limit_fits_a_long_route_but_not_more():
    wp = {"lat": -35.363261, "lon": 149.165230, "alt_m": 15.5}
    assert parse_message(upload(waypoints=[wp] * 50))[1] is None        # about 3 KB
    assert len(upload(waypoints=[wp] * 50)) < 8192
    assert parse_message(" " * 8200 + upload())[1] is not None


def test_bad_upload_reply_names_the_action():
    reply = json.loads(bad_request_reply(upload(waypoints=[]), "why"))
    assert (reply["request_id"], reply["action"], reply["result"]) == ("u1", "upload_route", "bad_request")


def test_a_huge_number_is_an_error_never_an_exception():
    """review fix: math.isfinite(10**400) raises OverflowError."""
    text = upload().replace("-35.36", "1" + "0" * 400, 1)
    assert parse_message(text) == (None, "waypoint 1: lat, lon and alt_m must be numbers")


# --- chaos (Lesson 10) ------------------------------------------------------
def chaos(**over):
    base = {"type": "chaos", "request_id": "c1", "drone_id": 2, "drop_percent": 30, "cut_s": 10}
    base.update(over)
    return json.dumps(base)


def test_valid_chaos_parses():
    assert parse_message(chaos()) == (
        {"type": "chaos", "request_id": "c1", "drone_id": 2, "action": "chaos",
         "drop_percent": 30, "cut_s": 10.0}, None)


def test_chaos_edges_are_allowed():
    assert parse_message(chaos(drop_percent=0, cut_s=0))[1] is None
    assert parse_message(chaos(drop_percent=100, cut_s=60))[1] is None
    assert parse_message(chaos(cut_s=2.5))[0]["cut_s"] == 2.5


@pytest.mark.parametrize("text", [
    chaos(drop_percent=101),
    chaos(drop_percent=-1),
    chaos(drop_percent=2.5),
    chaos(drop_percent=True),
    chaos(drop_percent="30"),
    chaos(drop_percent=None),
    chaos(cut_s=61),
    chaos(cut_s=-1),
    chaos(cut_s=True),
    chaos(cut_s="10"),
    chaos().replace("10", "NaN"),
    chaos().replace("10", "Infinity"),
    chaos(drone_id="2"),
    chaos(request_id=""),
    json.dumps({"type": "chaos", "request_id": "c1", "drone_id": 2}),   # no numbers at all
])
def test_bad_chaos_gives_an_error(text):
    message, error = parse_message(text)
    assert message is None
    assert isinstance(error, str) and error


def test_bad_chaos_reply_names_the_action():
    reply = json.loads(bad_request_reply(chaos(drop_percent=101), "why"))
    assert (reply["request_id"], reply["action"], reply["result"]) == ("c1", "chaos", "bad_request")
