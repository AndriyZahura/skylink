# skylink

A drone fleet dashboard: simulated ArduPilot copters → MAVLink → a Python bridge →
WebSocket → a React + TypeScript operator screen. It has a live map, alerts for link loss,
low battery and GPS, route upload, and a "bad link" switch to test all of that.

**Demo (no setup):** https://andriyzahura.github.io/skylink/

The demo plays recorded flights of real ArduPilot SITL copters (survey and patrol routes).
Click a drone, press **Play**. Try the **Bad link** buttons to see the alerts fire.

## Run it live (with the simulator)

Needs Docker, Python 3.12+ with [uv](https://docs.astral.sh/uv/), Node 22 and pnpm.

```bash
(cd sim && docker compose up -d --build)   # 3 simulated copters (the first build takes a while)
(cd bridge && uv run bridge)              # MAVLink <-> WebSocket on 127.0.0.1:8765; keep it running
pnpm install && pnpm dev                  # in a second terminal: the dashboard on http://127.0.0.1:5173
```

Simulators only: no real vehicles, no real data.

A full write-up (architecture, what I learned) is coming.
