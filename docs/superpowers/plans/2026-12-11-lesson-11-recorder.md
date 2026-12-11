# Lesson 11: recorder + demo flights

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` §8.2 (recorder), §8.6.

## Decisions (user, 2026-12-11)
- D1 = A: the bridge records everything it sends, one run per folder; a separate script
  cuts per (drone, flight).
- D2: include the low-battery flight now (start-up params only).

## Claude's calls
- `t` = monotonic seconds since the run started, 3 decimals; wall time once in the header.
- Recorder hooks `Hub.publish` (everything every screen gets). `send_to` answers are not
  recorded.
- tlog: pymavlink `setup_logfile(path, "ab")` per copter, appended across reconnects,
  closed with the link (pymavlink's own close leaves it open).
- A flight = armed → disarmed from the drone's snapshots, ±3 s; the newest route sent
  before the window goes first at t = 0.
- Clips: `web/public/recordings/<name>.jsonl` + `index.json`; tlogs: `demo/tlog/<run>/`;
  raw runs: `demo/runs/` (git-ignored).
- Flight script (`uv run fly-demo`) talks to the bridge like the page: upload, Start
  (retried while the autopilot has no position estimate after boot), RTL after the last
  point (not when a failsafe already sent it home), done when disarmed.
- Low battery: `sim/low-battery.parm` (BATT_CAPACITY 500 mAh, low at 200 → RTL,
  critical at 60 → land), only for `LOW_BATTERY_SYSID`.
- Real time (speed-up 1): a faster sim would make a faster replay.

## Tests
- `bridge/tests/test_recorder.py`: header, t since start, message kept as sent, write
  after close, Hub records broadcasts only, tlog per port + append + close, env switch.
- `bridge/tests/test_cut.py`: flights from snapshots, padding, route first, no route,
  pad at run start, header + index merge.
- `bridge/tests/test_demo_flights.py`: metres → lat/lon, routes inside protocol limits,
  "last point reached".

## Live check
- Run 1: drones 1–3 fly grid / perimeter / point-to-point at once; cut into 3 clips.
- Run 2: `LOW_BATTERY_SYSID=3`, drone 3 flies the low-battery patrol; the autopilot RTLs.
