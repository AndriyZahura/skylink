# skylink

A ground control dashboard for a small drone fleet. Simulated ArduPilot copters talk
MAVLink to a Python bridge, and the bridge feeds a React + TypeScript operator screen
over WebSocket. The screen has a live map, alerts, route planning and upload, and a
"bad link" switch that breaks the radio link on purpose to show what the operator sees
when it fails.

**Live demo (no setup):** https://andriyzahura.github.io/skylink/

![The public demo: four recorded flights on the map; the selected drone's battery failsafe has just turned it home](docs/screenshot.jpg)

The demo plays recorded flights of real ArduPilot SITL copters: a grid survey, a
perimeter patrol, a point-to-point run, and a patrol on a small battery where the
autopilot's failsafe turns the drone home. Click a drone and press **Play**. Use
**Bad link → Cut 10 s** to see a "link lost" alert fire and clear.

## What it does

- **Fleet view.** 3–5 copters at once: positions, headings and routes on a map, a fleet
  list, and a detail panel with an attitude indicator, mode, battery, GPS and link quality.
- **Commands.** Arm, disarm, take off, start route, hold, resume, return home, land. The
  bridge checks its own rules before ArduPilot does (for example, take off only when the
  drone itself reports it is on the ground) and answers every command with a result.
- **Routes.** Click on the map to add points, drag to move, set a height per point, then
  upload. The upload is the MAVLink mission handshake: the drone pulls each item, then
  accepts or refuses the whole mission. Routes change only on the ground or while holding.
- **Route files.** Import and export QGroundControl `.plan` and Mission Planner
  `.waypoints`; import Google Earth `.kml`. A file far from the drone (over 5 km) can be
  moved next to it, keeping its shape.
- **Alerts and events.** Link lost (no data for 3 s), link degraded (over 10 % lost),
  battery low (under 30 %) and critical (under 15 %), GPS lost. Each alert fires once,
  can be acknowledged, and re-arms only after its condition has been clear for 5 s.
  Autopilot messages and mode changes go into an event stream.
- **Bad-link switch, on two layers.** The bridge can drop a share of a drone's MAVLink
  packets or cut them for some seconds; the page can drop or cut the messages it gets
  from the bridge. Link quality is measured on both layers, so each one shows up in its
  own numbers, and the same alert rules fire.
- **Recording and replay.** The bridge records what it sends to the screens, plus raw
  `.tlog` files that QGroundControl and Mission Planner open. The public page plays the
  recordings through the same interface the live connection uses.

## Architecture

```mermaid
flowchart LR
  subgraph sim["Docker: ArduPilot SITL"]
    c1["Copter 1"]
    c2["Copter 2"]
    c3["Copter 3"]
  end
  bridge["Bridge (Python, asyncio)<br/>per-drone state, link quality,<br/>command rules, mission upload,<br/>recorder, bad-link switch"]
  page["Dashboard (React + TypeScript)<br/>map, alerts, route editor"]
  rec[("Recordings<br/>.jsonl + .tlog")]
  public["Public page on GitHub Pages<br/>(same dashboard, replay source)"]

  c1 & c2 & c3 <-->|"MAVLink 2 over TCP"| bridge
  bridge <-->|"JSON over WebSocket"| page
  bridge --> rec --> public
```

| Part | What it does |
|---|---|
| **Simulator** (`sim/`) | One Docker container runs 3–5 ArduPilot SITL copters: the real autopilot code with simulated physics, so each one behaves and talks like a real drone. |
| **Bridge** (`bridge/`) | Holds one MAVLink connection per copter (reconnects on its own), keeps each drone's state, measures link quality from MAVLink sequence numbers and heartbeats, runs commands and mission uploads, and serves JSON over WebSocket. A browser can't open raw TCP, so something has to sit in between. |
| **Core** (`packages/core/`) | Plain TypeScript with no React: protocol types, alert rules, route file parsers, route checks and the replay player, so a React Native app can reuse them. |
| **Dashboard** (`web/`) | React + TypeScript + MapLibre. All state lives in one store, changed by a single reducer; each component reads only what it shows. |
| **Public page** | The same dashboard built in replay mode: static files, no bridge and no simulator. |

Both data sources implement one `TelemetrySource` interface (`LiveSource` for the
WebSocket, `ReplaySource` for recordings), so the rest of the app can't tell them apart.
The page's bad-link switch is a third source that wraps either one.

The message format is in [docs/protocol.md](docs/protocol.md). The design, with the
reason for each decision, is in
[docs/superpowers/specs](docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md).

## Run it live

Needs Docker, Python 3.12+ with [uv](https://docs.astral.sh/uv/), Node 22 and pnpm.

```bash
(cd sim && docker compose up -d --build)   # 3 simulated copters (the first build takes a while)
(cd bridge && uv run bridge)              # MAVLink <-> WebSocket on 127.0.0.1:8765; keep it running
pnpm install && pnpm dev                  # in a second terminal: the dashboard on http://127.0.0.1:5173
```

Everything listens on `127.0.0.1` only. The bridge accepts WebSocket connections only
from the dashboard's own origin, so another web page open in the same browser can't
send commands to the drones.

**Record new demo flights:**

```bash
(cd bridge && SKYLINK_RECORD=../demo/runs uv run bridge)          # records while it runs
(cd bridge && uv run fly-demo 1=grid-survey 2=perimeter-patrol)   # in a second terminal
(cd bridge && uv run cut-recording ../demo/runs/<run> 1=grid-survey 2=perimeter-patrol)
```

`LOW_BATTERY_SYSID=3 docker compose up -d` (in `sim/`) gives copter 3 a small battery
for the low-battery flight.

## Tests

```bash
pnpm test && pnpm typecheck         # TypeScript (Vitest): core and dashboard
(cd bridge && uv run pytest -q)     # Python (pytest): the bridge
```

On the Python side the tests cover the link quality math, the mission upload handshake
against a fake drone, the command rules, the recorder and the cutter. On the TypeScript
side they cover the alert rules, route files (import, export, then import again gives
the same route), the store and the replay player. GitHub Actions runs the TypeScript
checks and publishes the demo on every push to `main`.

## Repository

```text
sim/            ArduPilot SITL fleet in Docker
bridge/         MAVLink <-> WebSocket bridge, recorder, demo flight script (Python)
packages/core/  shared TypeScript: protocol, alerts, route files, replay
web/            the dashboard (React + Vite); web/public/recordings = the demo flights
tools/          small test clients (heartbeat printer, WebSocket client)
docs/           protocol and design
demo/tlog/      raw MAVLink logs of the demo flights
```

## Known gaps

- No MAVLink signing or encryption; live mode is meant for one machine.
- Maps need the internet; a field setup would need offline tiles.
- Link quality comes from lost packets only; a real radio would add signal strength.
- Route files with heights above sea level come in with empty heights, to be filled in
  by hand: converting them needs home's height above sea level.
- A drone that has never connected doesn't appear in the list.
- In the demo, drones 3 and 4 start from the same spot (both flights were flown by the
  same simulated copter).

Simulators only: no real vehicles and no real data. Routes are survey and patrol
patterns.

**Next:** an ESP32 sensor node (IMU + GPS) with its own firmware that joins the same
map over MAVLink, and a React Native tablet app over BLE.
