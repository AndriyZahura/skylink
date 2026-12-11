import json

from skylink_bridge import link as link_module
from skylink_bridge.link import VehicleLink
from skylink_bridge.recorder import Recorder
from skylink_bridge.server import Hub


class Clock:
    def __init__(self, t: float) -> None:
        self.t = t

    def __call__(self) -> float:
        return self.t


def lines(path):
    return [json.loads(line) for line in path.read_text().splitlines()]


def test_header_has_wall_start_and_format(tmp_path):
    rec = Recorder(tmp_path / "run", clock=Clock(100.0), wall=lambda: 1765450000.5)
    rec.close()
    (header,) = lines(tmp_path / "run" / "bridge.jsonl")
    assert header["skylink_recording"] == 1
    assert header["started_ms"] == 1765450000500
    assert header["started"].startswith("2025-12-11T")


def test_each_message_gets_seconds_since_start_and_is_kept_as_sent(tmp_path):
    clock = Clock(100.0)
    rec = Recorder(tmp_path / "run", clock=clock, wall=lambda: 0.0)
    clock.t = 101.25
    rec.write('{"type":"event","drone_id":2,"text":"armed"}')
    clock.t = 103.0
    rec.write('{"type":"snapshot","drone_id":1}')
    rec.close()
    _, first, second = lines(tmp_path / "run" / "bridge.jsonl")
    assert first == {"t": 1.25, "msg": {"type": "event", "drone_id": 2, "text": "armed"}}
    assert second["t"] == 3.0


def test_write_after_close_is_ignored(tmp_path):
    rec = Recorder(tmp_path / "run", clock=Clock(0.0), wall=lambda: 0.0)
    rec.close()
    rec.write('{"type":"snapshot"}')   # the last tick can race Ctrl-C: must not raise
    assert len(lines(tmp_path / "run" / "bridge.jsonl")) == 1


def test_tlog_name_per_port(tmp_path):
    rec = Recorder(tmp_path / "run", clock=Clock(0.0), wall=lambda: 0.0)
    assert rec.tlog_path(5770) == tmp_path / "run" / "port-5770.tlog"


class SpyRecorder:
    def __init__(self) -> None:
        self.texts: list[str] = []

    def write(self, text: str) -> None:
        self.texts.append(text)


def test_hub_records_what_everyone_gets_but_not_private_answers():
    spy = SpyRecorder()
    hub = Hub(recorder=spy)
    hub.publish_snapshot(1, '{"type":"snapshot","drone_id":1}')
    hub.publish('{"type":"event","drone_id":1}')
    hub.publish_route(1, 1, '{"type":"route","drone_id":1}')
    hub.publish_route(1, 1, '{"type":"route","drone_id":1}')   # same version: not sent, not recorded
    hub.send_to(7, '{"type":"command_result"}')
    assert spy.texts == ['{"type":"snapshot","drone_id":1}', '{"type":"event","drone_id":1}',
                         '{"type":"route","drone_id":1}']


class LoggingConn:
    def __init__(self) -> None:
        self.logfiles: list[tuple[str, str]] = []
        self.logfile = None

    def setup_logfile(self, path, mode="wb"):
        self.logfiles.append((path, mode))

    def close(self):
        pass


def test_link_writes_a_tlog_and_appends_after_a_reconnect(monkeypatch, tmp_path):
    conns: list[LoggingConn] = []

    def fake_connection(*_args, **_kwargs):
        conns.append(LoggingConn())
        return conns[-1]

    monkeypatch.setattr(link_module.mavutil, "mavlink_connection", fake_connection)
    path = tmp_path / "port-5760.tlog"
    link = VehicleLink(5760, tlog_path=path)
    link._connect(now=1.0)
    link._drop(now=2.0, reason="test")
    link._connect(now=10.0)
    assert [c.logfiles for c in conns] == [[(str(path), "ab")], [(str(path), "ab")]]


def test_link_without_a_recorder_writes_no_tlog(monkeypatch):
    conn = LoggingConn()
    monkeypatch.setattr(link_module.mavutil, "mavlink_connection", lambda *a, **k: conn)
    VehicleLink(5760)._connect(now=1.0)
    assert conn.logfiles == []


def test_closing_a_link_closes_its_tlog(monkeypatch, tmp_path):
    conn = LoggingConn()
    monkeypatch.setattr(link_module.mavutil, "mavlink_connection", lambda *a, **k: conn)
    link = VehicleLink(5760, tlog_path=tmp_path / "x.tlog")
    link._connect(now=1.0)
    conn.logfile = open(tmp_path / "x.tlog", "ab")   # what pymavlink's setup_logfile holds
    link.close()
    assert conn.logfile.closed   # else the last packets wait in a buffer and are lost


def test_no_record_folder_means_no_recorder(tmp_path):
    from skylink_bridge.main import start_recorder
    assert start_recorder(None) is None
    assert start_recorder("") is None
    rec = start_recorder(str(tmp_path))
    assert rec.folder.parent == tmp_path and (rec.folder / "bridge.jsonl").exists()
    rec.close()


class BrokenRecorder:
    def __init__(self) -> None:
        self.calls = 0

    def write(self, text: str) -> None:
        self.calls += 1
        raise OSError(28, "No space left on device")


def test_a_failing_recorder_never_stops_the_screens(monkeypatch):
    sent: list[str] = []
    monkeypatch.setattr("skylink_bridge.server.broadcast", lambda clients, text: sent.append(text))
    rec = BrokenRecorder()
    hub = Hub(recorder=rec)
    hub.publish("a")
    hub.publish("b")
    assert sent == ["a", "b"]            # the live page keeps getting data
    assert rec.calls == 1                # recording is switched off after the first failure
    assert hub.recorder is None
    assert "No space left" in hub.record_error


def test_a_tlog_that_cannot_be_opened_does_not_stop_the_link(monkeypatch, tmp_path):
    class NoLogConn(LoggingConn):
        def setup_logfile(self, path, mode="wb"):
            raise OSError(13, "Permission denied")

    conn = NoLogConn()
    monkeypatch.setattr(link_module.mavutil, "mavlink_connection", lambda *a, **k: conn)
    link = VehicleLink(5760, tlog_path=tmp_path / "x.tlog")
    link._connect(now=1.0)              # must not raise: the bridge would stop
    assert link.connected
    assert link.tlog_path is None       # no second try on every reconnect
