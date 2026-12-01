"""Entry point: `uv run bridge`. Polls every copter, prints the fleet table once a second."""
from __future__ import annotations

import os
import sys
import time

from skylink_bridge.link import VehicleLink
from skylink_bridge.table import render_table

DEFAULT_PORTS = "5760,5770,5780"
LOOP_SLEEP_S = 0.01     # one short pause per round: no busy loop
TABLE_EVERY_S = 1.0


def parse_ports(text: str) -> list[int]:
    return [int(p) for p in text.split(",") if p.strip()]


def main() -> None:
    ports = parse_ports(os.environ.get("SKYLINK_PORTS", DEFAULT_PORTS))
    links = [VehicleLink(p) for p in ports]
    last_table = 0.0
    try:
        while True:
            now = time.monotonic()
            for link in links:
                link.poll(now)
            if now - last_table >= TABLE_EVERY_S:
                last_table = now
                sys.stdout.write("\033[2J\033[H")   # clear screen, cursor home
                print(f"skylink bridge: {len(links)} copters (Ctrl-C to stop)\n")
                print(render_table(links, now))
                sys.stdout.flush()
            time.sleep(LOOP_SLEEP_S)
    except KeyboardInterrupt:
        pass
    finally:
        for link in links:
            link.close()


if __name__ == "__main__":
    main()
