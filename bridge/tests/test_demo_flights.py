import math

from skylink_bridge.demo_flights import ROUTES, last_point_reached, offset, waypoints


def metres(a, b):
    """Rough distance between two (lat, lon) points."""
    dn = math.radians(b[0] - a[0]) * 6_378_137
    de = math.radians(b[1] - a[1]) * 6_378_137 * math.cos(math.radians(a[0]))
    return math.hypot(dn, de)


def test_offset_moves_by_the_asked_metres():
    home = (-35.363261, 149.165230)
    assert abs(metres(home, offset(*home, 100, 0)) - 100) < 0.5
    assert abs(metres(home, offset(*home, 0, 100)) - 100) < 0.5
    north = offset(*home, 100, 0)
    assert north[0] > home[0] and north[1] == home[1]   # lat first, north = bigger lat


def test_every_route_fits_the_bridge_rules():
    # protocol: 1-50 points, alt_m 2-120
    for name in ROUTES:
        pts = waypoints(name, -35.36, 149.16)
        assert 1 <= len(pts) <= 50, name
        assert all(2 <= p["alt_m"] <= 120 for p in pts), name


def test_only_the_last_point_counts_as_done():
    assert last_point_reached({"kind": "waypoint", "text": "reached waypoint 5 of 5"})
    assert not last_point_reached({"kind": "waypoint", "text": "reached waypoint 4 of 5"})
    assert not last_point_reached({"kind": "statustext", "text": "reached waypoint 5 of 5"})
