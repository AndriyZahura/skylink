"""Test helpers: build MAVLink messages with a real header (sysid, compid, seq)."""
import skylink_bridge  # noqa: F401  (sets MAVLINK20 before pymavlink loads)
from pymavlink import mavutil

mavlink = mavutil.mavlink


def frame(msg, sysid: int = 1, compid: int = 1):
    """Pack msg as if sent by (sysid, compid), then parse it back like the bridge would."""
    sender = mavlink.MAVLink(None, srcSystem=sysid, srcComponent=compid)
    return mavlink.MAVLink(None).parse_char(msg.pack(sender))
