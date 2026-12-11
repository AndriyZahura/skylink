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
    link._connected_at = link._last_rx = link._last_wire_rx = 1.0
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


class RecordingMav(FakeMav):
    def __init__(self):
        self.commands = []

    def command_long_send(self, *args):
        self.commands.append(args)


def test_ack_and_reason_reach_the_tracker():
    link = connected_link([frame(mavlink.MAVLink_heartbeat_message(2, 3, 81, 0, 3, 3), sysid=2)])
    link._rates_sent = True
    link._conn.mav = RecordingMav()
    link.poll(now=1.5)                      # learns sysid 2
    link.commands.start("disarm", "r1", 7, now=1.5)
    assert link._conn.mav.commands[-1][:3] == (2, 1, 400)   # to drone 2's autopilot
    link._conn.msgs += [   # ACK first, reason right after: how ArduPilot does it
        frame(mavlink.MAVLink_command_ack_message(400, 4), sysid=2),
        frame(mavlink.MAVLink_statustext_message(2, b"Disarm: not landed"), sysid=2),
    ]
    link.poll(now=2.0)
    assert link.command_results == [{"request_id": "r1", "client_id": 7, "action": "disarm",
                                     "result": "refused", "text": "FAILED: Disarm: not landed"}]
    assert link.statustexts == [(2, "Disarm: not landed")]   # still an event for everyone


def test_send_command_while_disconnected_is_a_no_op():
    link = VehicleLink(5760)
    link.send_command(400, [1, 0, 0, 0, 0, 0, 0])       # must not raise; the timeout answers


def test_landed_state_is_requested():
    from skylink_bridge.link import RATES_US
    assert mavlink.MAVLINK_MSG_ID_EXTENDED_SYS_STATE in RATES_US


# --- Lesson 7: route upload messages -----------------------------------------

class MissionMav(RecordingMav):
    def __init__(self):
        super().__init__()
        self.counts, self.items = [], []

    def mission_count_send(self, *args):
        self.counts.append(args)

    def mission_item_int_send(self, *args):
        self.items.append(args)


def mission_link():
    link = connected_link([frame(mavlink.MAVLink_heartbeat_message(2, 3, 81, 0, 3, 3), sysid=2)])
    link._rates_sent = True
    link._conn.mav = MissionMav()
    link.poll(now=1.5)                      # learns sysid 2
    return link


WPS = [{"lat": -35.36, "lon": 149.16, "alt_m": 15.0}]


def test_mission_count_and_items_go_to_the_drone():
    link = mission_link()
    link.mission.start("r1", 7, WPS, -35.36, 149.16, now=1.5)
    assert link._conn.mav.counts == [(2, 1, 3, 0)]          # drone 2's autopilot, 3 items, mission type 0
    link._conn.msgs += [frame(mavlink.MAVLink_mission_request_int_message(255, 190, 2, 0), sysid=2)]
    link.poll(now=1.6)
    [item] = link._conn.mav.items
    assert item[:5] == (2, 1, 2, 6, 16)                     # target, seq 2, relative alt, NAV_WAYPOINT


def test_old_mission_request_is_answered_too():
    """ArduPilot may ask with MISSION_REQUEST (the older, float version)."""
    link = mission_link()
    link.mission.start("r1", 7, WPS, -35.36, 149.16, now=1.5)
    link._conn.msgs += [frame(mavlink.MAVLink_mission_request_message(255, 190, 1, 0), sysid=2)]
    link.poll(now=1.6)
    assert [i[2] for i in link._conn.mav.items] == [1]


def test_mission_ack_reaches_the_upload():
    link = mission_link()
    link.mission.start("r1", 7, WPS, -35.36, 149.16, now=1.5)
    link._conn.msgs += [frame(mavlink.MAVLink_mission_ack_message(255, 190, 0, 0), sysid=2)]
    link.poll(now=1.6)
    assert [r["result"] for r in link.command_results] == ["accepted"]
    assert link.mission.route == WPS
    # Lesson 8: then DO_SET_MISSION_CURRENT (224). Not in the air -> param1 = item 1, the take off
    assert link._conn.mav.commands[-1][:5] == (2, 1, 224, 0, 1)


def test_set_current_in_the_air_is_point_1():
    link = mission_link()
    link.state.landed_state = "IN_AIR"
    link.mission.start("r1", 7, WPS, -35.36, 149.16, now=1.5)
    link._conn.msgs += [frame(mavlink.MAVLink_mission_ack_message(255, 190, 0, 0), sysid=2)]
    link.poll(now=1.6)
    assert link._conn.mav.commands[-1][:5] == (2, 1, 224, 0, 2)


def test_set_current_ack_does_not_end_a_pending_command():
    """Its COMMAND_ACK (224) is not the answer the pending command waits for."""
    link = mission_link()
    link.commands.start("hold", "c1", 7, now=1.5)
    link._conn.msgs += [frame(mavlink.MAVLink_command_ack_message(224, 0), sysid=2)]
    link.poll(now=1.6)
    assert link.command_results == [] and link.commands.pending is not None


def test_other_mission_types_are_ignored():
    """Fences and rally points use the same messages with another mission_type."""
    link = mission_link()
    link.mission.start("r1", 7, WPS, -35.36, 149.16, now=1.5)
    link._conn.msgs += [frame(mavlink.MAVLink_mission_ack_message(255, 190, 0, 1), sysid=2),
                        frame(mavlink.MAVLink_mission_request_int_message(255, 190, 0, 1), sysid=2)]
    link.poll(now=1.6)
    assert link.command_results == [] and link._conn.mav.items == []


def test_waypoint_reached_is_kept_for_events():
    link = mission_link()
    link._conn.msgs += [frame(mavlink.MAVLink_mission_item_reached_message(3), sysid=2)]
    link.poll(now=1.6)
    assert link.reached == [3]


def test_mission_current_is_requested():
    from skylink_bridge.link import RATES_US
    assert RATES_US[mavlink.MAVLINK_MSG_ID_MISSION_CURRENT] == 1_000_000


def test_mission_send_while_disconnected_is_a_no_op():
    link = VehicleLink(5760)
    link.send_mission_count(3)              # must not raise; the upload's timeout answers


# --- chaos (Lesson 10) ------------------------------------------------------
class EveryOther:
    """A fake dice: the 1st packet is thrown away, the 2nd kept, and so on."""

    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return 0.0 if self.n % 2 else 0.99


def beat(seq, sysid=1):
    """A HEARTBEAT with a chosen sequence number, as if sent by the drone's autopilot."""
    sender = mavlink.MAVLink(None, srcSystem=sysid, srcComponent=1)
    sender.seq = seq
    msg = mavlink.MAVLink_heartbeat_message(2, 3, 81, 0, 3, 3)
    return mavlink.MAVLink(None).parse_char(msg.pack(sender))


def test_dropped_packets_show_as_loss_and_change_nothing_else():
    link = connected_link([beat(s) for s in range(1, 11)])
    link._rates_sent = True
    link.chaos._rng = EveryOther()
    link.chaos.set(drop_percent=50, cut_s=0, now=1.0)
    link.poll(now=2.0)
    assert link.quality.loss_percent(2.0) > 0          # the gaps were counted
    assert link.quality.packets[0][0] == 2.0
    # seqs 2, 4, 6, 8, 10 got through: the first one is not a gap, then 4 gaps of 1
    assert sum(p[1] for p in link.quality.packets) == 4


def test_dropped_packet_does_not_reach_the_state():
    link = connected_link([beat(1)])
    link._rates_sent = True
    link.chaos.set(drop_percent=100, cut_s=0, now=1.0)
    link.poll(now=2.0)
    assert link.state is None
    assert link.quality.packets == []
    assert link.receiving is False


def test_a_cut_does_not_reconnect_but_the_heartbeat_ages():
    link = connected_link([])
    link._rates_sent = True
    link.poll(now=2.0)
    link._conn.msgs = [beat(1)]
    link.poll(now=2.5)                                  # a normal packet first
    link.chaos.set(drop_percent=0, cut_s=10, now=3.0)
    seq = 2
    for now in (4.0, 6.0, 8.0, 10.0, 12.0):             # packets keep arriving for 9 s
        link._conn.msgs = [beat(seq)]
        seq += 1
        link.poll(now=now)
        assert link.connected is True, now
    assert link.quality.heartbeat_age(12.0) == 12.0 - 2.5
    # the cut is over at 13.0: packets count again
    link._conn.msgs = [beat(seq)]
    link.poll(now=13.5)
    assert link.connected is True
    assert link.quality.heartbeat_age(13.5) == 0.0


def test_real_silence_still_reconnects_during_chaos():
    link = connected_link([beat(1)])
    link._rates_sent = True
    link.poll(now=2.0)
    link.chaos.set(drop_percent=50, cut_s=0, now=2.0)
    link.poll(now=6.9)                                  # quiet socket, under 5 s
    assert link.connected is True
    link.poll(now=7.1)                                  # 5.1 s of nothing on the wire
    assert link.connected is False
    assert "no data for 5 s" in link.status


def test_chaos_survives_a_reconnect():
    link = connected_link([])
    link.chaos.set(drop_percent=40, cut_s=0, now=1.0)
    link._drop(2.0, "x")
    assert link.chaos.drop_percent == 40
