# Lesson 4: WebSocket + JSON snapshots Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The bridge runs a WebSocket server on `127.0.0.1:8765` and streams a JSON `snapshot` per drone at 5 Hz plus `event` messages; the user's Node/TS client prints them.

**Architecture:** `main.py` moves to asyncio. One task polls the MAVLink links every 10 ms (same non-blocking `poll` as Lesson 3). One task builds a snapshot per drone every 200 ms, runs the event detector, and broadcasts both to every connected client. A small `Hub` owns the client set and sends each new client the latest snapshots right away. Snapshot building and event detection are pure functions over a link, so they are tested without sockets.

**Tech Stack:** Python 3.12 via `uv`, `pymavlink` 2.4.x, `websockets` (asyncio API, `websockets.asyncio.server`), `pytest`. Client: Node 20.18 with the built-in `WebSocket` (`--experimental-websocket`, the same API the browser has), TypeScript run by `tsx`, pnpm.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (sections 8.2, 8.3, 8.3a, lesson 4 in 11)

## Global Constraints

- Server binds `127.0.0.1` only (never `0.0.0.0`). Port from env `SKYLINK_WS_PORT`, default `8765`.
- Snapshot shape is the one the user designed (below, and in `docs/protocol.md`). Field names are exact.
- `drone_id` = the copter's MAVLink sysid (user's call, option A). A link that has never delivered a message sends no snapshot and no events.
- `ts` = wall-clock ms (`int(time.time() * 1000)`). Ages come from `time.monotonic()`. No monotonic value is ever put in a message.
- `seq` counts per drone, from 0 at bridge start, +1 per snapshot sent for that drone.
- While a drone is not receiving: `link.connected = false`, `link.loss_percent = null`, `heartbeat_age_s` keeps climbing, all other groups keep their last known values.
- Modes, vehicle type, MAV_STATE and GPS fix go out as strings, prefix stripped (`"QUADROTOR"`, `"STANDBY"`, `"3D"`). Unknown → `null`.
- JSON is encoded with `allow_nan=False`: a NaN or Infinity is a bug, not a message.
- Messages from clients are ignored in this lesson (commands come in Lesson 6); bad input never crashes the bridge.
- **Hands-on:** `tools/ws-client/client.ts` is written by the user. Claude writes the scaffold and gives hints only on request.
- Commits only after the user approves; no Claude attribution lines.

### The snapshot (user's design)

```ts
type Snapshot = {
  type: "snapshot";
  seq: number; ts: number; drone_id: number;
  status:   { sysid: number | null; vehicle_type: string | null; mode: string | null;
              armed: boolean | null; system_status: string | null };
  position: { lat: number | null; lon: number | null; alt_m: number | null;
              heading_deg: number | null; groundspeed_ms: number | null; climb_ms: number | null };
  attitude: { roll_deg: number | null; pitch_deg: number | null; yaw_deg: number | null };
  battery:  { pct: number | null; volts: number | null };
  gps:      { fix: string | null; sats: number | null };
  link:     { connected: boolean; loss_percent: number | null;
              heartbeat_age_s: number | null; status: string };
};
```

### The event (Claude's call)

```ts
type DroneEvent = {
  type: "event";
  ts: number; drone_id: number;
  kind: "link_lost" | "link_restored" | "mode" | "armed" | "disarmed" | "system_status" | "statustext";
  severity: "info" | "warning" | "critical";
  text: string;               // e.g. "mode STABILIZE → LOITER", "link lost: no data for 5 s"
};
```

Severity: `link_lost` warning; `link_restored`, `mode`, `armed`, `disarmed` info; `system_status` critical for CRITICAL / EMERGENCY / FLIGHT_TERMINATION, else info; `statustext` from MAV_SEVERITY 0–2 critical, 3–4 warning, 5–7 info.

## Review Focus

1. A client that connects while drones are flying sees every drone at once, not a blank screen for the first tick.
2. A client that vanishes mid-broadcast (Ctrl-C, closed tab): the bridge keeps running, other clients keep getting data.
3. Fleet stopped: exactly one `link_lost` per drone, not one per reconnect attempt; fleet back: exactly one `link_restored`. A busy port (connected, no data) is not "restored".
4. JSON the browser can parse: no `NaN`, no `Infinity`, no Python-only types.
5. Port 8765 already taken: the bridge exits with one clear line, not a traceback.

---

### Task 1: State additions for the protocol

**Files:**
- Modify: `bridge/skylink_bridge/vehicle.py` (HEARTBEAT handler, dataclass)
- Modify: `bridge/skylink_bridge/link.py` (`receiving`, STATUSTEXT capture)
- Test: `bridge/tests/test_vehicle.py`, `bridge/tests/test_link.py`

**Interfaces:**
- Produces:
  - `VehicleState.vehicle_type: str | None` (MAV_TYPE name without `MAV_TYPE_`), `VehicleState.system_status: str | None` (MAV_STATE name without `MAV_STATE_`), both set from HEARTBEAT.
  - `VehicleLink.receiving -> bool` (property): connected and at least one autopilot message since this connect.
  - `VehicleLink.statustexts: list[tuple[int, str]]` — (severity, text) from autopilot STATUSTEXT, appended in `_read`; the consumer clears it.

- [ ] **Step 1: Write failing tests.**
  - `test_heartbeat_sets_type_and_system_status`: HEARTBEAT type 2, system_status 3 → `vehicle_type == "QUADROTOR"`, `system_status == "STANDBY"`.
  - `test_receiving_needs_data_after_connect` (`test_link.py`): a link with a fake conn that returns one framed HEARTBEAT, set `connected=True`, `_connected_at=_last_rx=1.0`; before poll `receiving is False`; after `poll(2.0)` `receiving is True`.
  - `test_statustext_is_captured`: fake conn returns a framed STATUSTEXT(severity 4, "PreArm: GPS") → after poll `statustexts == [(4, "PreArm: GPS")]`.
- [ ] **Step 2: Run** `uv run pytest -q` → Expected: 3 new tests FAIL.
- [ ] **Step 3: Implement.** Enum names via `mavutil.mavlink.enums[...][n].name`; unknown number → `None`.
- [ ] **Step 4: Run** `uv run pytest -q` → Expected: 26 passed.

### Task 2: Snapshot builder + protocol doc

**Files:**
- Create: `bridge/skylink_bridge/snapshot.py`, `bridge/tests/test_snapshot.py`, `docs/protocol.md`
- Modify: `bridge/skylink_bridge/table.py` (import `GPS_FIX_NAMES` from `snapshot.py` instead of defining it)
- Modify: spec §8.3 (link to `docs/protocol.md`; `drone_id` = sysid; MAV_STATE added) and §12 (gap: a drone that never connected is not shown)

**Interfaces:**
- Consumes: `VehicleLink.state`, `.quality`, `.receiving`, `.status` (Task 1).
- Produces:
  - `GPS_FIX_NAMES: dict[int, str]` (moved from `table.py`).
  - `build_snapshot(link, seq: int, now: float, ts_ms: int) -> dict | None` — `None` when `link.state is None`; `now` is monotonic (for ages), `ts_ms` is wall clock.
  - `encode(msg: dict) -> str` — `json.dumps(msg, allow_nan=False, separators=(",", ":"))`.

- [ ] **Step 1: Write failing tests** (FakeLink/FakeQuality as in `test_table.py`).
  - `test_no_state_no_snapshot`: → `None`.
  - `test_full_snapshot_shape`: state with sysid 2, STABILIZE, armed False, lat −35.36, battery 87, gps_fix 3, sats 10; receiving, loss 1.5, hb age 0.4; seq 7, ts 1700000000000 → exact dict equality with the user's shape (all groups, `gps.fix == "3D"`, `drone_id == 2`, `status.sysid == 2`).
  - `test_disconnected_keeps_values_and_nulls_loss`: receiving False, quality loss 0.0 → `link.connected is False`, `link.loss_percent is None`, `position.lat` still −35.36, `link.status` passed through.
  - `test_unknown_gps_fix_is_null`: gps_fix None → `gps.fix is None`.
  - `test_encode_rejects_nan`: `encode({"x": float("nan")})` raises `ValueError`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `uv run pytest -q` → Expected: all pass (table tests still green after the move).
- [ ] **Step 5: Write `docs/protocol.md`:** endpoint, both types above, the per-drone `seq` rule, the "new client gets latest snapshots" rule, the null rules, the event kinds and severities, client→bridge messages "ignored until Lesson 6".

### Task 3: Event detector

**Files:**
- Create: `bridge/skylink_bridge/events.py`, `bridge/tests/test_events.py`

**Interfaces:**
- Consumes: `VehicleLink.state`, `.receiving`, `.status`, `.statustexts` (Task 1).
- Produces: `class EventDetector` (one per link) with `check(link, ts_ms: int) -> list[dict]` — compares with what it saw last call, returns events in the `DroneEvent` shape, clears `link.statustexts`. Nothing before the drone's first message. First sight sets the baseline and emits nothing.

- [ ] **Step 1: Write failing tests.**
  - `test_first_sight_is_silent`: receiving link, mode STABILIZE → `[]`.
  - `test_mode_change`: STABILIZE then LOITER → one event, `kind "mode"`, text contains `STABILIZE` and `LOITER`.
  - `test_armed_and_disarmed`: False → True → False → `armed`, then `disarmed`.
  - `test_link_lost_once`: receiving True, then False on three calls → exactly one `link_lost`, severity `warning`, text contains `link.status`.
  - `test_link_restored_once`: lost, then receiving True → one `link_restored`.
  - `test_busy_port_is_not_restored`: lost, then connected but `receiving False` → no `link_restored`.
  - `test_system_status_critical`: STANDBY → CRITICAL → `system_status`, severity `critical`.
  - `test_statustext_severity_and_drain`: statustexts `[(2, "EKF failsafe"), (6, "Arming motors")]` → two events, severities `critical`, `info`; `link.statustexts == []` after.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4: Run** `uv run pytest -q` → Expected: all pass.

### Task 4: WebSocket server + async main

**Files:**
- Modify: `bridge/pyproject.toml` (`uv add 'websockets>=14'`)
- Create: `bridge/skylink_bridge/server.py`, `bridge/tests/test_server.py`
- Modify: `bridge/skylink_bridge/main.py`

**Interfaces:**
- Consumes: `build_snapshot`, `encode` (Task 2), `EventDetector` (Task 3), `VehicleLink.poll`.
- Produces:
  - `class Hub`: `clients: set`, `latest: dict[int, str]` (drone_id → last encoded snapshot), `async handler(ws)` (add client, send every `latest` value, then read and ignore incoming messages until it closes, remove client), `publish_snapshot(drone_id: int, text: str)` (store in `latest`, broadcast), `publish(text: str)` (broadcast only). Broadcast with `websockets.asyncio.server.broadcast`, which never waits on a slow client.
  - `main()` → `asyncio.run(run())`. `run()`: serve `hub.handler` on `127.0.0.1:SKYLINK_WS_PORT`; poll task (every 10 ms: `link.poll(time.monotonic())`); tick task (every 200 ms: per link `build_snapshot` with its own seq counter, `EventDetector.check`, publish); table task (every 1 s, header adds `ws://127.0.0.1:8765, N clients`). Port in use → print `port 8765 is busy (another bridge running?)` and exit 1. Ctrl-C → close links.

- [ ] **Step 1: Write failing tests** (sync tests that call `asyncio.run`, real server on port 0, client from `websockets.asyncio.client.connect`; no new test dependency).
  - `test_new_client_gets_latest_snapshots`: `publish_snapshot(1, ...)`, `publish_snapshot(2, ...)`, then connect → first two received messages are those two.
  - `test_broadcast_reaches_all_clients`: two clients, `publish('{"type":"event"}')` → both receive it.
  - `test_client_leaving_does_not_break_others`: client A closes; `publish` → client B still receives; `len(hub.clients) == 1`.
  - `test_client_messages_are_ignored`: client sends `"not json"` → connection stays open, next `publish` still arrives.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement `server.py`, then `main.py`.** **Step 4: Run** `uv run pytest -q` → Expected: all pass.

### Task 5 (HANDS-ON, user): Node/TS test client

**Files:**
- Create (Claude): `tools/ws-client/package.json` (devDeps `tsx`, `typescript`; script `"start": "node --experimental-websocket --import tsx client.ts"`), `tools/ws-client/tsconfig.json` (`lib: ["ES2022", "DOM"]`, strict), `tools/ws-client/protocol.ts` (`Snapshot`, `DroneEvent`, `BridgeMessage = Snapshot | DroneEvent`, exactly as above), `tools/ws-client/.gitignore` (`node_modules/`)
- Create (user): `tools/ws-client/client.ts`

**Interfaces:**
- Consumes: `docs/protocol.md`, `protocol.ts`. (Lesson 5 moves `protocol.ts` into the shared TS `core` package.)

- [ ] **Step 1 (Claude):** scaffold, `pnpm install` in `tools/ws-client`.
- [ ] **Step 2 (user):** write `client.ts`: connect to `ws://127.0.0.1:8765`, `JSON.parse` each message as `BridgeMessage`, print one line per snapshot (drone, mode, alt, battery, loss, hb age) and every event, say when the socket closes. Hint ladder after 10–15 min stuck.
- [ ] **Step 3: Run** `pnpm start` with the bridge up → Expected: lines for drones 1, 2, 3, ~5 per second each. Send `[HANDS-ON-DONE]` to LEARNING.

### Task 6: Live check against SITL

- [ ] **Step 1:** fleet up, `uv run bridge`, user's client running → snapshots for 3 drones; `connected true`, loss 0.0, hb age < 1.5. (Review Focus 1: start the client after the bridge has run a while → all three drones in the first lines.)
- [ ] **Step 2 (Review Focus 3):** `docker compose -f sim/docker-compose.yml stop` → within ~5 s one `link_lost` per drone; snapshots keep coming with `connected false`, `loss null`, hb age climbing. `start` → one `link_restored` per drone.
- [ ] **Step 3 (Review Focus 2):** run two clients, Ctrl-C one → the other keeps printing; the table shows 1 client.
- [ ] **Step 4 (Review Focus 5):** start a second bridge → one clear line, exit code 1.
- [ ] **Step 5: Commit** (after user approval): `bridge/`, `tools/ws-client/` (no `node_modules`), `docs/protocol.md`, spec edit, this plan — `feat(bridge): WebSocket server with JSON snapshots and events`.
