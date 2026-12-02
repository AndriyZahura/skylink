from skylink_bridge.link import VehicleLink
from tests.helpers import frame, mavlink


class ExplodingConn:
    def recv_match(self, blocking=False):
        raise ValueError("unexpected parser error")

    def close(self):
        pass


def test_unexpected_error_drops_only_that_link():
    link = VehicleLink(5760)
    link._conn = ExplodingConn()
    link.connected = True
    link.poll(now=1.0)                # must not raise
    assert link.connected is False
    assert "ValueError" in link.status
    assert "retry in" in link.status


class FakeMav:
    def heartbeat_send(self, *args):
        pass

    def command_long_send(self, *args):
        pass


class QueueConn:
    """Hands out pre-framed messages, then None (like a quiet socket)."""

    def __init__(self, msgs):
        self.msgs = list(msgs)
        self.mav = FakeMav()

    def recv_match(self, blocking=False):
        return self.msgs.pop(0) if self.msgs else None

    def close(self):
        pass


def connected_link(msgs):
    link = VehicleLink(5760)
    link._conn = QueueConn(msgs)
    link.connected = True
    link._connected_at = link._last_rx = 1.0
    return link


def test_receiving_needs_data_after_connect():
    link = connected_link([frame(mavlink.MAVLink_heartbeat_message(2, 3, 81, 0, 3, 3))])
    assert link.receiving is False
    link.poll(now=2.0)
    assert link.receiving is True


def test_statustext_is_captured():
    link = connected_link([frame(mavlink.MAVLink_statustext_message(4, b"PreArm: GPS"))])
    link.poll(now=2.0)
    assert link.statustexts == [(4, "PreArm: GPS")]
