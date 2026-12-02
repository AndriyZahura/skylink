"""Stand-ins for VehicleLink and LinkQuality, so tests need no socket."""
from dataclasses import dataclass, field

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
    quality: FakeQuality = field(default_factory=FakeQuality)
    connected: bool = True
    receiving: bool = True
    status: str = "ok"
    statustexts: list = field(default_factory=list)
