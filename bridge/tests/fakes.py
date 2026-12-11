"""Stand-ins for VehicleLink and LinkQuality, so tests need no socket."""
from dataclasses import dataclass, field

from skylink_bridge.chaos import Chaos
from skylink_bridge.commands import CommandTracker
from skylink_bridge.mission import MissionUpload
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
    sent: list = field(default_factory=list)            # (command_id, params) "sent" to the copter
    command_results: list = field(default_factory=list)
    chaos: Chaos = field(default_factory=Chaos)
    commands: CommandTracker = None
    mission: MissionUpload = None
    count_sent: list = field(default_factory=list)      # MISSION_COUNTs "sent"
    items_sent: list = field(default_factory=list)      # MISSION_ITEM_INT seqs "sent"
    reached: list = field(default_factory=list)
    current_set: list = field(default_factory=list)     # DO_SET_MISSION_CURRENT seqs "sent"

    def __post_init__(self):
        self.commands = CommandTracker(lambda cmd, params: self.sent.append((cmd, params)))
        self.mission = MissionUpload(self.count_sent.append, lambda item: self.items_sent.append(item.seq),
                                     self.current_set.append,
                                     lambda: self.state is not None and self.state.landed_state == "IN_AIR")
