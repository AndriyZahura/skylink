"""Tests for LinkQuality. The code under test (skylink_bridge/link_quality.py) is
written by hand by the project owner; these tests define what it must do."""
import pytest

from skylink_bridge.link_quality import LinkQuality


def feed(q: LinkQuality, seqs, now: float) -> None:
    for s in seqs:
        q.on_packet(s, now)


def test_no_packets_is_zero_loss():
    q = LinkQuality()
    assert q.loss_percent(10.0) == 0.0
    assert q.heartbeat_age(10.0) is None


def test_consecutive_is_zero_loss():
    q = LinkQuality()
    feed(q, range(10), now=1.0)
    assert q.loss_percent(1.0) == 0.0


def test_simple_gap():
    q = LinkQuality()
    feed(q, [0, 2], now=1.0)          # 1 lost, 2 received
    assert q.loss_percent(1.0) == pytest.approx(33.33, abs=0.01)


def test_wraparound_gap():
    q = LinkQuality()
    feed(q, [250, 251, 3], now=1.0)   # lost 252..255 and 0..2 = 7, received 3
    assert q.loss_percent(1.0) == pytest.approx(70.0)


def test_wrap_without_loss():
    q = LinkQuality()
    feed(q, [254, 255, 0, 1], now=1.0)
    assert q.loss_percent(1.0) == 0.0


def test_old_losses_leave_window():
    q = LinkQuality()
    feed(q, [0, 5], now=0.0)          # 4 lost at t=0
    feed(q, range(6, 16), now=6.0)    # all fine at t=6; t=0 is outside the 5 s window
    assert q.loss_percent(6.0) == 0.0


def test_heartbeat_age():
    q = LinkQuality()
    q.on_heartbeat(10.0)
    assert q.heartbeat_age(13.5) == pytest.approx(3.5)


def test_reset_first_packet_not_lost():
    q = LinkQuality()
    q.on_packet(10, 0.0)
    q.reset()                         # e.g. reconnect: sequence starts somewhere new
    q.on_packet(200, 1.0)
    assert q.loss_percent(1.0) == 0.0


def test_reset_keeps_heartbeat_age():
    q = LinkQuality()
    q.on_heartbeat(10.0)
    q.reset()                         # a reconnect forgets the sequence, not the heartbeat
    assert q.heartbeat_age(12.0) == pytest.approx(2.0)


def test_window_stays_small_without_queries():
    # The bridge may record packets for a long time without asking for loss_percent.
    # Old packets must still be forgotten, or memory grows forever.
    q = LinkQuality()
    for t in range(100):              # one packet per second for 100 s
        q.on_packet(t % 256, float(t))
    assert len(q.packets) <= 6        # only the last 5 s (plus the edge) are kept
