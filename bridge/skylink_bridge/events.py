"""Turns changes in one drone's state into `event` messages (shape: docs/protocol.md).

One EventDetector per link. Each call compares what the link shows now with what
it showed last call, so a change gives exactly one event, however long it lasts.
"""
from __future__ import annotations

from skylink_bridge.mission import route_index

CRITICAL_STATES = {"CRITICAL", "EMERGENCY", "FLIGHT_TERMINATION"}


def _statustext_severity(mav_severity: int) -> str:
    # MAV_SEVERITY: 0 EMERGENCY, 1 ALERT, 2 CRITICAL, 3 ERROR, 4 WARNING, 5 NOTICE, 6 INFO, 7 DEBUG
    if mav_severity <= 2:
        return "critical"
    return "warning" if mav_severity <= 4 else "info"


class EventDetector:
    def __init__(self) -> None:
        self._seen: dict | None = None   # what we saw last call; None = never seen

    def check(self, link, ts_ms: int) -> list[dict]:
        s = link.state
        if s is None:
            return []
        now = {"receiving": link.receiving, "mode": s.mode, "armed": s.armed,
               "system_status": s.system_status}
        before, self._seen = self._seen, now
        events: list[tuple[str, str, str]] = []   # (kind, severity, text)

        def changed(field: str) -> bool:
            # None -> value is not a change: that field just got its starting point
            # (e.g. the first message was ATTITUDE and HEARTBEAT came a tick later).
            return None not in (before[field], now[field]) and before[field] != now[field]

        if before is not None:   # first sight only sets the starting point
            if before["receiving"] and not now["receiving"]:
                events.append(("link_lost", "warning", f"link lost: {link.status}"))
            elif not before["receiving"] and now["receiving"]:
                events.append(("link_restored", "info", "link restored"))
            if changed("mode"):
                events.append(("mode", "info", f"mode {before['mode']} → {now['mode']}"))
            if changed("armed"):
                kind = "armed" if now["armed"] else "disarmed"
                events.append((kind, "info", kind))
            if changed("system_status"):
                sev = "critical" if now["system_status"] in CRITICAL_STATES else "info"
                events.append(("system_status", sev,
                               f"state {before['system_status']} → {now['system_status']}"))

        for mav_severity, text in link.statustexts:
            events.append(("statustext", _statustext_severity(mav_severity), text))
        link.statustexts.clear()

        route = link.mission.route
        for seq in link.reached:
            i = route_index(seq, route)
            if i is not None:   # the home slot and the take off are not route points
                events.append(("waypoint", "info", f"reached waypoint {i + 1} of {len(route)}"))
        link.reached.clear()

        return [{"type": "event", "ts": ts_ms, "drone_id": s.sysid,
                 "kind": kind, "severity": sev, "text": text} for kind, sev, text in events]
