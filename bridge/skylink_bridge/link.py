"""One MAVLink connection to one copter: connect, reconnect, read, and talk back.

The bridge owns reconnecting. pymavlink's default on a dropped TCP link is to
print "EOF on TCP socket" on every read; we turn that into an exception instead.
"""
from __future__ import annotations

import sys

import skylink_bridge  # noqa: F401  (sets MAVLINK20 before pymavlink loads)
from pymavlink import mavutil

from skylink_bridge.chaos import Chaos
from skylink_bridge.commands import CommandTracker
from skylink_bridge.link_quality import LinkQuality
from skylink_bridge.mission import MissionItem, MissionUpload
from skylink_bridge.vehicle import AUTOPILOT_COMPONENT, VehicleState

mavlink = mavutil.mavlink

GCS_SYSTEM = 255          # ground station convention
GCS_COMPONENT = 190       # MAV_COMP_ID_MISSIONPLANNER
BACKOFF_S = [1, 2, 5]     # wait before retry 1, 2, 3+
SILENCE_S = 5.0           # connected but nothing heard for this long -> reconnect
GCS_HEARTBEAT_S = 1.0
MAX_MSGS_PER_POLL = 200   # don't let one busy copter starve the others
MISSION_TYPE = 0          # MAV_MISSION_TYPE_MISSION (fences and rally points use 1 and 2)

# Message id -> interval in microseconds (SET_MESSAGE_INTERVAL).
RATES_US = {
    mavlink.MAVLINK_MSG_ID_GLOBAL_POSITION_INT: 200_000,  # 5 Hz
    mavlink.MAVLINK_MSG_ID_ATTITUDE: 200_000,             # 5 Hz
    mavlink.MAVLINK_MSG_ID_VFR_HUD: 500_000,              # 2 Hz
    mavlink.MAVLINK_MSG_ID_SYS_STATUS: 1_000_000,         # 1 Hz
    mavlink.MAVLINK_MSG_ID_GPS_RAW_INT: 1_000_000,        # 1 Hz
    mavlink.MAVLINK_MSG_ID_EXTENDED_SYS_STATE: 500_000,   # 2 Hz: on the ground or in the air (buttons)
    mavlink.MAVLINK_MSG_ID_MISSION_CURRENT: 1_000_000,    # 1 Hz: which waypoint it flies to
}


class LinkLost(Exception):
    pass


def _raise_link_lost(*_args) -> None:
    raise LinkLost("connection closed by the copter")


class VehicleLink:
    def __init__(self, port: int, host: str = "127.0.0.1", tlog_path=None) -> None:
        self.port = port
        self.host = host
        self.state: VehicleState | None = None
        self.quality = LinkQuality()
        self.connected = False
        self.status = "not connected yet"
        self._conn = None
        self._failures = 0
        self._next_attempt = 0.0
        self._connected_at = 0.0
        self._last_rx = 0.0
        self._last_wire_rx = 0.0   # last packet that reached the socket, chaos or not (silence rule)
        self.chaos = Chaos()       # the operator's test switch: kept over reconnects
        self.tlog_path = tlog_path   # Lesson 11: raw MAVLink log of this copter, or None
        self._last_gcs_hb = 0.0
        self._rates_sent = False
        self.statustexts: list[tuple[int, str]] = []   # (severity, text); the reader clears it
        self.commands = CommandTracker(self.send_command)
        self.command_results: list[dict] = []          # finished commands + uploads; the tick drains it
        self.mission = MissionUpload(self.send_mission_count, self.send_mission_item, self.set_mission_current,
                                     lambda: self.state is not None and self.state.landed_state == "IN_AIR")
        self.reached: list[int] = []                   # MISSION_ITEM_REACHED seqs; the event detector drains it

    # --- public -----------------------------------------------------------
    def poll(self, now: float) -> None:
        if not self.connected:
            if now >= self._next_attempt:
                self._connect(now)
            return
        try:
            self._read(now)
            self._check_silence(now)
            self._send_gcs_heartbeat(now)
        except (LinkLost, OSError) as e:
            self._drop(now, str(e) or e.__class__.__name__)
        except Exception as e:  # noqa: BLE001 — one bad link must never stop the others
            self._drop(now, f"unexpected {e.__class__.__name__}: {e}")

    @property
    def receiving(self) -> bool:
        """Connected AND the copter has sent something since this connect."""
        return self.connected and self._last_rx > self._connected_at

    def send_command(self, command_id: int, params: list[float]) -> None:
        """COMMAND_LONG to this copter's autopilot. While disconnected it does nothing:
        the tracker's timeout then answers "no_answer"."""
        if not self.connected or self.state is None:
            return
        try:
            self._conn.mav.command_long_send(
                self.state.sysid, AUTOPILOT_COMPONENT, command_id, 0, *params)
        except OSError:
            pass   # the next poll notices the dead socket and reconnects

    def send_mission_count(self, count: int) -> None:
        """MISSION_COUNT: starts an upload. Like send_command, nothing while disconnected."""
        if not self.connected or self.state is None:
            return
        try:
            self._conn.mav.mission_count_send(self.state.sysid, AUTOPILOT_COMPONENT, count, MISSION_TYPE)
        except OSError:
            pass

    def send_mission_item(self, item: MissionItem) -> None:
        """MISSION_ITEM_INT: one item, the one the drone asked for."""
        if not self.connected or self.state is None:
            return
        try:
            self._conn.mav.mission_item_int_send(
                self.state.sysid, AUTOPILOT_COMPONENT, item.seq, item.frame, item.command,
                0, 1,   # current: no; autocontinue: yes, go on to the next item
                item.param1, item.param2, item.param3, item.param4, item.x, item.y, item.z,
                MISSION_TYPE)
        except OSError:
            pass

    def set_mission_current(self, seq: int) -> None:
        """Which mission item the drone flies next (DO_SET_MISSION_CURRENT). Its COMMAND_ACK
        matches no pending command, so the command tracker ignores it. Fire and forget: the
        snapshot's mission.current (MISSION_CURRENT) shows whether it took."""
        self.send_command(mavlink.MAV_CMD_DO_SET_MISSION_CURRENT, [seq, 0, 0, 0, 0, 0, 0])

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except OSError:
                pass
            logfile = getattr(self._conn, "logfile", None)   # pymavlink's close leaves it open
            if logfile is not None:
                logfile.close()
        self._conn = None
        self.connected = False

    # --- connection -------------------------------------------------------
    def _connect(self, now: float) -> None:
        try:
            conn = mavutil.mavlink_connection(
                f"tcp:{self.host}:{self.port}",
                source_system=GCS_SYSTEM, source_component=GCS_COMPONENT,
                retries=0,  # one attempt; we schedule retries ourselves
            )
        except OSError as e:
            self._schedule_retry(now, e.strerror or str(e))
            return
        conn.handle_eof = conn.handle_disconnect = _raise_link_lost
        if self.tlog_path is not None:
            # Append: after a reconnect the same file goes on (one tlog per copter per run).
            try:
                conn.setup_logfile(str(self.tlog_path), mode="ab")
            except OSError as e:   # no tlog is no reason to lose the drone
                print(f"port {self.port}: no tlog ({e}); going on without it", file=sys.stderr)
                self.tlog_path = None
        self._conn = conn
        self.connected = True
        # Keep the last failure reason visible until data really flows.
        self.status = ("no data yet" if self._failures == 0
                       else f"no data yet (last try: {self.status})")
        self._connected_at = self._last_rx = self._last_wire_rx = now
        self._last_gcs_hb = 0.0
        self._rates_sent = False
        self.quality.reset()

    def _schedule_retry(self, now: float, reason: str) -> None:
        delay = BACKOFF_S[min(self._failures, len(BACKOFF_S) - 1)]
        self._failures += 1
        self._next_attempt = now + delay
        self.status = f"{reason}, retry in {delay} s"

    def _drop(self, now: float, reason: str) -> None:
        self.close()
        self.quality.reset()
        self._schedule_retry(now, reason)

    def _check_silence(self, now: float) -> None:
        # Wire time, not _last_rx: a chaos cut throws packets away, but the socket is alive.
        if now - self._last_wire_rx < SILENCE_S:
            return
        if self.state is None or self._last_wire_rx == self._connected_at:
            raise LinkLost(f"no data for {SILENCE_S:.0f} s (port busy with another client?)")
        raise LinkLost(f"no data for {SILENCE_S:.0f} s")

    # --- receive ----------------------------------------------------------
    def _read(self, now: float) -> None:
        for _ in range(MAX_MSGS_PER_POLL):
            msg = self._conn.recv_match(blocking=False)
            if msg is None:
                return
            if msg.get_type() == "BAD_DATA":   # e.g. SITL boot text before MAVLink
                continue
            if msg.get_srcComponent() != AUTOPILOT_COMPONENT:
                continue
            self._last_wire_rx = now
            if self.chaos.drop(now):   # before anything counts it: the loss math must see the gap
                continue
            self._last_rx = now
            self._failures = 0
            self.status = "ok"
            if self.state is None:
                self.state = VehicleState(sysid=msg.get_srcSystem())
            self.quality.on_packet(msg.get_seq(), now)
            if msg.get_type() == "HEARTBEAT":
                self.quality.on_heartbeat(now)
            elif msg.get_type() == "STATUSTEXT":
                self.statustexts.append((msg.severity, msg.text))
                self.command_results += self.commands.on_text(msg.severity, msg.text, now)
            elif msg.get_type() == "COMMAND_ACK":
                self.command_results += self.commands.on_ack(msg.command, msg.result, now)
            elif msg.get_type() in ("MISSION_REQUEST_INT", "MISSION_REQUEST"):
                if msg.mission_type == MISSION_TYPE:
                    self.command_results += self.mission.on_request(msg.seq, now)
            elif msg.get_type() == "MISSION_ACK":
                if msg.mission_type == MISSION_TYPE:
                    self.command_results += self.mission.on_ack(msg.type, now)
            elif msg.get_type() == "MISSION_ITEM_REACHED":
                self.reached.append(msg.seq)
            self.state.apply(msg, now)
            if not self._rates_sent:
                self._request_rates()

    # --- send -------------------------------------------------------------
    def _send_gcs_heartbeat(self, now: float) -> None:
        if now - self._last_gcs_hb < GCS_HEARTBEAT_S:
            return
        self._last_gcs_hb = now
        self._conn.mav.heartbeat_send(
            mavlink.MAV_TYPE_GCS, mavlink.MAV_AUTOPILOT_INVALID, 0, 0, mavlink.MAV_STATE_ACTIVE)

    def _request_rates(self) -> None:
        for msg_id, interval_us in RATES_US.items():
            self._conn.mav.command_long_send(
                self.state.sysid, AUTOPILOT_COMPONENT,
                mavlink.MAV_CMD_SET_MESSAGE_INTERVAL, 0,
                msg_id, interval_us, 0, 0, 0, 0, 0)
        self._rates_sent = True
