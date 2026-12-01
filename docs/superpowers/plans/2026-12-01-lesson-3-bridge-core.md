# Lesson 3: Bridge core Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Python bridge connects to every SITL copter, keeps each one's live state and link quality, and prints a live table in the terminal.

**Architecture:** One `VehicleLink` per copter owns a pymavlink TCP connection, reconnects with backoff, sends a ground-station HEARTBEAT once a second and requests message rates. Every received message updates a `VehicleState` (pure data, built from many small messages) and a `LinkQuality` (packet loss from sequence numbers + heartbeat age). A main loop polls all links without blocking and prints the table once a second. No WebSocket yet (Lesson 4).

**Tech Stack:** Python 3.12 via `uv`, `pymavlink` 2.4.x, `pytest`.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (sections 8.2, 8.3a)

## Global Constraints

- Project folder `bridge/`, package `skylink_bridge`, run with `uv run bridge` from `bridge/`.
- Copter ports from env `SKYLINK_PORTS`, default `5760,5770,5780`; host `127.0.0.1`.
- Bridge identity: source system `255`, source component `190` (ground station convention).
- MAVLink 2 on send: set `MAVLINK20=1` in the environment before importing pymavlink.
- Only messages from component `1` (the autopilot) update state and link quality.
- Link quality window: 5 s. Heartbeat age: seconds since the last autopilot HEARTBEAT.
- Rates (SET_MESSAGE_INTERVAL, command 511, interval in µs): GLOBAL_POSITION_INT 5 Hz (200000), ATTITUDE 5 Hz (200000), VFR_HUD 2 Hz (500000), SYS_STATUS 1 Hz (1000000), GPS_RAW_INT 1 Hz (1000000).
- Main loop never blocks: `blocking=False` reads + `time.sleep(0.01)` per round (Lesson 2 lesson).
- **Hands-on:** `bridge/skylink_bridge/link_quality.py` is written by the user. Claude writes its tests first and gives hints only on request.
- Commits: only after the user approves; no Claude attribution lines.

## Review Focus

1. A copter that is down when the bridge starts: the bridge must keep running and connect once the copter appears.
2. A copter that goes away mid-run (container stopped): no crash; heartbeat age climbs; when it comes back, the bridge reconnects and re-requests rates.
3. First packet after a reconnect: must not count as loss (sequence tracking resets).
4. Unknown values from MAVLink (battery_remaining −1, heading 65535): shown as "–", never as −1 % or 655 °.
5. Another client already on a copter's port (one client per SITL port): the bridge waits and retries, with a clear log line, instead of hanging silently.

---

### Task 1: Project + vehicle state

**Files:**
- Create: `bridge/pyproject.toml`, `bridge/.python-version` (`3.12`)
- Create: `bridge/skylink_bridge/__init__.py`, `bridge/skylink_bridge/vehicle.py`
- Create: `bridge/tests/helpers.py`, `bridge/tests/test_vehicle.py`

**Interfaces:**
- Produces:
  - `tests.helpers.frame(msg, sysid=1, compid=1) -> MAVLink_message` — packs then parses, so the header (sysid, compid, seq) is real.
  - `VehicleState` dataclass (`vehicle.py`): `sysid: int`, `mode: str | None`, `armed: bool | None`, `lat: float | None`, `lon: float | None`, `alt_m: float | None` (relative to home), `heading_deg: float | None`, `groundspeed_ms: float | None`, `climb_ms: float | None`, `roll_deg / pitch_deg / yaw_deg: float | None`, `battery_pct: int | None`, `battery_v: float | None`, `gps_fix: int | None`, `sats: int | None`, `msg_times: dict[str, float]` (last time each message type arrived).
  - `VehicleState.apply(msg, now: float) -> bool` — returns False (and changes nothing) for messages not from component 1.

- [ ] **Step 1: `pyproject.toml`.** Name `skylink-bridge`, `requires-python = ">=3.12"`, dependency `pymavlink>=2.4.50,<2.5`, dev group `pytest`, script `bridge = "skylink_bridge.main:main"`. Then `cd bridge && uv sync`.
- [ ] **Step 2: Write `tests/test_vehicle.py` (fails: no module).** Tests:
  - `test_heartbeat_sets_mode_and_armed`: HEARTBEAT(type 2, autopilot 3, base_mode 81, custom_mode 0) → `mode == "STABILIZE"`, `armed is False`; base_mode 209 (81+128) → `armed is True`.
  - `test_global_position_converts_units`: lat −353632610, lon 1491652300, relative_alt 12500, hdg 9000 → `lat == -35.363261`, `lon == 149.16523`, `alt_m == 12.5`, `heading_deg == 90.0`.
  - `test_unknown_heading_and_battery_are_none`: hdg 65535 → `heading_deg is None`; SYS_STATUS battery_remaining −1 → `battery_pct is None`; voltage 12600 → `battery_v == 12.6`.
  - `test_attitude_radians_to_degrees`: roll 0.5236 → `roll_deg ≈ 30.0` (abs 0.01).
  - `test_gps_and_vfr_hud`: GPS_RAW_INT fix_type 3, satellites_visible 10 → `gps_fix == 3`, `sats == 10`; VFR_HUD groundspeed 4.2, climb −0.5 → stored as is.
  - `test_ignores_other_components`: HEARTBEAT from compid 190 → `apply` returns False, `mode is None`.
  - `test_records_message_times`: apply ATTITUDE at now=5.0 → `msg_times["ATTITUDE"] == 5.0`.
- [ ] **Step 3: Run** `uv run pytest tests/test_vehicle.py -q` → Expected: FAIL (`ModuleNotFoundError`).
- [ ] **Step 4: Implement `vehicle.py`.** Mode via `mavutil.mode_string_v10(msg)`; armed via `base_mode & 128`.
- [ ] **Step 5: Run** `uv run pytest tests/test_vehicle.py -q` → Expected: 7 passed.

### Task 2 (HANDS-ON, user): Link quality

**Files:**
- Create (Claude): `bridge/tests/test_link_quality.py`
- Create (user): `bridge/skylink_bridge/link_quality.py`

**Interfaces:**
- Produces: `class LinkQuality` with `WINDOW_S = 5.0` and
  - `on_packet(seq: int, now: float) -> None` — every autopilot packet (any type), `seq` 0–255.
  - `on_heartbeat(now: float) -> None`
  - `loss_percent(now: float) -> float` — lost / (received + lost) × 100 over the last 5 s; `0.0` with no packets.
  - `heartbeat_age(now: float) -> float | None` — `None` before the first heartbeat.
  - `reset() -> None` — forget sequence tracking (called on reconnect); keeps the last heartbeat time.

- [ ] **Step 1 (Claude): Write the tests.**
  - `test_no_packets_is_zero_loss`: → `0.0`; `heartbeat_age(10.0) is None`.
  - `test_consecutive_is_zero_loss`: seq 0..9 at t=1.0 → `0.0`.
  - `test_simple_gap`: seq 0, 2 → 1 lost, 2 received → `≈ 33.33` (abs 0.01).
  - `test_wraparound_gap`: seq 250, 251, 3 → 7 lost (252–255, 0–2), 3 received → `70.0`.
  - `test_wrap_without_loss`: seq 254, 255, 0, 1 → `0.0`.
  - `test_old_losses_leave_window`: seq 0, 5 at t=0.0 (4 lost); seq 6..15 at t=6.0 → `loss_percent(6.0) == 0.0`.
  - `test_heartbeat_age`: `on_heartbeat(10.0)` → `heartbeat_age(13.5) == 3.5`.
  - `test_reset_first_packet_not_lost`: seq 10 at t=0; `reset()`; seq 200 at t=1 → `0.0`.
- [ ] **Step 2: Run** `uv run pytest tests/test_link_quality.py -q` → Expected: FAIL (no module). The user sees red first.
- [ ] **Step 3 (user): Write `link_quality.py`** until the tests pass. Hint ladder after 10–15 min stuck.
- [ ] **Step 4: Run** → Expected: 8 passed. Send `[HANDS-ON-DONE]` to LEARNING.

### Task 3: Connections, rates, live table

**Files:**
- Create: `bridge/skylink_bridge/link.py`, `bridge/skylink_bridge/table.py`, `bridge/skylink_bridge/main.py`
- Create: `bridge/tests/test_table.py`

**Interfaces:**
- Consumes: `VehicleState`, `LinkQuality` (above).
- Produces:
  - `VehicleLink(port: int)` in `link.py`: attributes `port`, `state: VehicleState | None` (created on first autopilot message, sysid from header), `quality: LinkQuality`, `connected: bool`; method `poll(now: float) -> None` — connects if needed (backoff 1 s → 2 s → 5 s max, one log line per failed attempt), reads all waiting messages without blocking, feeds `quality.on_packet(msg.get_seq(), now)` and `state.apply`, calls `quality.on_heartbeat` for HEARTBEAT, sends the GCS HEARTBEAT (type 6, autopilot 8, base_mode 0, custom_mode 0, system_status 4) when 1 s has passed, and sends the five SET_MESSAGE_INTERVAL commands after each (re)connect to the copter's sysid/compid 1. Any socket error → close, `connected = False`, `quality.reset()`.
  - `render_table(links: list[VehicleLink], now: float) -> str` in `table.py`. Columns: `PORT ID MODE ARMED LAT LON ALT_m SPD_m/s HDG BAT_% GPS LOSS_% HB_AGE_s`. Unknown → `–`. Disconnected link → `PORT` + `no link`.
  - `main()` in `main.py`: read `SKYLINK_PORTS`, make links, loop: `poll` each, every 1 s clear the screen and print `render_table`, `time.sleep(0.01)`; Ctrl-C exits cleanly.

- [ ] **Step 1: Write `tests/test_table.py` (fails).**
  - `test_row_shows_values`: a link with a state (sysid 2, STABILIZE, disarmed, alt 12.5, battery 87) → row contains `2`, `STABILIZE`, `no`, `12.5`, `87`.
  - `test_unknown_values_show_dash`: battery_pct None, heading None → `–` in those columns.
  - `test_disconnected_link`: `connected=False`, port 5770 → row contains `5770` and `no link`.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement `table.py`, then `link.py` and `main.py`. **Step 4: Run** `uv run pytest -q` → Expected: all pass (7 + 8 + 3 = 18).

### Task 4: Live check against SITL

- [ ] **Step 1:** `docker compose -f sim/docker-compose.yml up -d`, then `cd bridge && uv run bridge`.
  Expected: 3 rows, sysids 1–3, STABILIZE, `no`, lat ≈ −35.363 / −35.3629 / −35.3625, LOSS 0.0, HB age < 1.5, values refresh every second.
- [ ] **Step 2 (Review Focus 2):** `docker compose -f sim/docker-compose.yml stop` → all rows `no link` or HB age climbing; no crash. `start` again → rows come back within ~10 s.
- [ ] **Step 3 (Review Focus 1):** start the bridge with the fleet stopped → `no link` rows with retry log lines; start the fleet → rows appear.
- [ ] **Step 4 (Review Focus 5):** run `tools/heartbeats.py` first, then the bridge → the busy port is retried with a clear log line.
- [ ] **Step 5: Rates check:** with a temporary debug print or pymavlink message counts, ATTITUDE arrives ≈ 5/s per copter.
- [ ] **Step 6: Commit** (after user approval): `bridge/` (+ this plan) — `feat(bridge): MAVLink connections, vehicle state and link quality`.
