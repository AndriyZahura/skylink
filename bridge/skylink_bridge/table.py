"""Plain-text fleet table for the terminal (a stand-in for the dashboard until Lesson 5)."""
from __future__ import annotations

from skylink_bridge.snapshot import GPS_FIX_NAMES

DASH = "–"


COLUMNS = [  # (title, width)
    ("PORT", 5), ("ID", 3), ("MODE", 10), ("ARMED", 5), ("LAT", 11), ("LON", 11),
    ("ALT_m", 6), ("SPD_m/s", 7), ("HDG", 4), ("BAT_%", 5), ("GPS", 7),
    ("LOSS_%", 6), ("HB_AGE_s", 8),
]


def _fmt(value, spec: str) -> str:
    return DASH if value is None else format(value, spec)


def _row(cells: list[str]) -> str:
    return "  ".join(cell.ljust(width) for cell, (_, width) in zip(cells, COLUMNS))


def render_table(links, now: float) -> str:
    lines = [_row([title for title, _ in COLUMNS])]
    for link in links:
        s = link.state
        if s is None:   # never heard from this copter yet
            label = "no link" if not link.connected else "connected"
            lines.append(f"{str(link.port).ljust(5)}  {label}: {link.status or 'no data yet'}")
            continue
        # Lost link: keep the last known values (like a real ground station) and say why.
        suffix = "" if link.connected else f"  <- no link: {link.status}"
        chaos = link.chaos.describe(now)   # the test switch: say so, or the loss looks real
        if chaos != "off":
            suffix += f"  <- chaos: {chaos}"
        q = link.quality
        armed = DASH if s.armed is None else ("YES" if s.armed else "no")
        fix = GPS_FIX_NAMES.get(s.gps_fix, str(s.gps_fix))
        gps = DASH if s.gps_fix is None else f"{fix}/{_fmt(s.sats, 'd')}"
        lines.append(_row([
            str(link.port), str(s.sysid), s.mode or DASH, armed,
            _fmt(s.lat, ".6f"), _fmt(s.lon, ".6f"), _fmt(s.alt_m, ".1f"),
            _fmt(s.groundspeed_ms, ".1f"), _fmt(s.heading_deg, ".0f"),
            _fmt(s.battery_pct, "d"), gps,
            _fmt(q.loss_percent(now), ".1f"), _fmt(q.heartbeat_age(now), ".1f"),
        ]) + suffix)
    return "\n".join(lines)
