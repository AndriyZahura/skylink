from dataclasses import dataclass

from skylink_bridge.table import render_table
from skylink_bridge.vehicle import VehicleState


class FakeQuality:
    def __init__(self, loss=0.0, age=0.4):
        self.loss, self.age = loss, age

    def loss_percent(self, now):
        return self.loss

    def heartbeat_age(self, now):
        return self.age


@dataclass
class FakeLink:
    port: int
    state: VehicleState | None
    quality: FakeQuality
    connected: bool = True
    status: str = ""


def row_for(link) -> str:
    return render_table([link], now=10.0).splitlines()[1]


def test_row_shows_values():
    s = VehicleState(sysid=2, mode="STABILIZE", armed=False, alt_m=12.5, battery_pct=87,
                     heading_deg=90.0, lat=-35.362861, lon=149.16523)
    row = row_for(FakeLink(5770, s, FakeQuality(loss=1.5, age=0.4)))
    for part in ("5770", "2", "STABILIZE", "no", "12.5", "87", "-35.362861", "1.5", "0.4"):
        assert part in row


def test_unknown_values_show_dash():
    s = VehicleState(sysid=1, battery_pct=None, heading_deg=None)
    row = row_for(FakeLink(5760, s, FakeQuality(age=None)))
    assert row.count("–") >= 3


def test_disconnected_link():
    row = row_for(FakeLink(5770, None, FakeQuality(), connected=False,
                           status="connection refused, retry in 2 s"))
    assert "5770" in row
    assert "no link" in row
    assert "connection refused" in row


def test_gps_fix_names():
    s3 = VehicleState(sysid=1, gps_fix=3, sats=10)
    s6 = VehicleState(sysid=1, gps_fix=6, sats=12)
    assert "3D/10" in row_for(FakeLink(5760, s3, FakeQuality()))
    assert "RTK/12" in row_for(FakeLink(5760, s6, FakeQuality()))


def test_lost_link_keeps_last_known_values():
    s = VehicleState(sysid=3, mode="STABILIZE", lat=-35.362461, lon=149.16523)
    row = row_for(FakeLink(5780, s, FakeQuality(age=7.2), connected=False,
                           status="Connection refused, retry in 5 s"))
    assert "-35.362461" in row      # last known position stays visible
    assert "7.2" in row             # heartbeat age keeps climbing
    assert "no link" in row
