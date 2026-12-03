import json

import pytest

from skylink_bridge.intake import bad_request_reply, parse_command


def cmd(**over):
    base = {"type": "command", "request_id": "r1", "drone_id": 2, "action": "arm"}
    base.update(over)
    return json.dumps(base)


def test_valid_command_parses():
    assert parse_command(cmd()) == (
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
    cmd(pad="x" * 2000),          # over 1 KB
])
def test_bad_input_gives_an_error_never_an_exception(text):
    command, error = parse_command(text)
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
