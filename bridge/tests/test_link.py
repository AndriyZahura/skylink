from skylink_bridge.link import VehicleLink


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
