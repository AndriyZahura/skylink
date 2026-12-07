# Lesson 7: Route upload, Start / Resume, route on the map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the dashboard, the operator uploads a fixed demo patrol to a drone, presses Start, and watches it take off and fly the route in AUTO, with the route drawn on the map and the current waypoint highlighted. Hold, then Resume, continues the route.

**Architecture:** The browser sends `upload_route` over the same WebSocket. The bridge checks it, then a per-drone `MissionUpload` runs the MAVLink mission handshake (we send MISSION_COUNT, the drone pulls each item with MISSION_REQUEST_INT, we answer MISSION_ITEM_INT, the drone ends with MISSION_ACK). Only an ACCEPTED upload becomes the drone's known route; the bridge sends it to every screen as a `route` message. `start` and `resume` are new actions in the existing `CommandTracker`; the bridge refuses them without a known route. The snapshot gains the drone's current waypoint (MISSION_CURRENT).

**Tech Stack:** Python bridge (pymavlink, websockets 17, pytest), TS `core` + React web (Vitest), MapLibre GL.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (8.2 commands + route upload, 8.3 `route` ownership, 8.4 map, 11 Lesson 7), `docs/protocol.md`

## Global Constraints

- Lesson 7 has NO route editor (Lesson 8). The only route is `demoPatrol()` (Task 4).
- Start with no known route is refused, never auto-uploaded (user, 2026-12-07). The page disables Start and says why; the bridge refuses it for every client.
- Routes change only on the ground or while holding (LOITER) (user, spec 8.4). The bridge refuses an upload otherwise.
- Mission layout (Claude's call): item 0 = home slot (drone's current lat/lon, alt 0, frame GLOBAL 0; ArduPilot overwrites it), item 1 = NAV_TAKEOFF (22) to 10 m, items 2.. = NAV_WAYPOINT (16), one per route point. Items 1.. use frame GLOBAL_RELATIVE_ALT_INT (6): altitudes are relative to home. x/y = lat/lon × 1e7 (int). `autocontinue` 1, `current` 0, `mission_type` 0. No item after the last waypoint: the copter holds there in AUTO; the operator presses Return home.
- `start` = DO_SET_MODE GUIDED (4) → ARM (400, p1 1) → NAV_TAKEOFF (22, p7 10) → DO_SET_MODE AUTO (3). `resume` = DO_SET_MODE AUTO. Both through `CommandTracker` (one pending command per drone, last wins, step names in errors).
- Bridge guards, checked in this order, for every client: start/resume need a known route ("no route on this drone: upload one first"); arm/takeoff/start need ON_GROUND (L6 rule); resume needs IN_AIR ("drone is on the ground: use Start"); upload needs ON_GROUND or mode LOITER ("routes change only on the ground or while holding (LOITER)") and a GPS position.
- Waypoint check (intake): 1–50 points; each `{lat, lon, alt_m}` finite numbers (not bool); lat −90..90, lon −180..180, not 0/0; alt_m 2..120 m. Message limit `MAX_TEXT` goes 1024 → 8192 bytes (a 50-point route is about 3 KB).
- Handshake timing (Claude's call): wait 1.5 s for the drone's next message; on silence resend MISSION_COUNT if no item was requested yet, else resend the last item; 3 resends in a row → `no_answer`; whole upload capped at 8 s (under the page's 10 s "bridge silent").
- A failed upload (refused or no_answer) sets the route to unknown (`null`): we no longer know what the drone holds, so Start is refused until an upload succeeds (null = unknown, as everywhere).
- A second upload while one runs is refused ("upload already in progress"). Commands (Land!) still work during an upload.
- L6 minor 1: when a refused command that is still waiting for its reason is replaced, texts in the next `REASON_WAIT_S` are not taken as the new command's reason (they belong to the old one). Cost: a real reason inside that 0.5 s is lost; the answer says only the MAV_RESULT.
- L6 minor 2: the page shape-checks `command_result` and `route` before using them.
- Claude writes all code; the user predicts, reads and explains. One seeded bug, findable from code + screen. Commit only after the user approves; no Claude attribution lines; one commit at the end of the lesson.

### Protocol additions (Claude's call)

```ts
type Waypoint = { lat: number; lon: number; alt_m: number }; // alt_m: relative to home
// screen -> bridge
type UploadRouteMsg = { type: "upload_route"; request_id: string; drone_id: number; waypoints: Waypoint[] };
// bridge -> everyone; on connect (catch-up) and on every change. null = unknown / none
type RouteMsg = { type: "route"; drone_id: number; waypoints: Waypoint[] | null };
// snapshot gains: mission: { current: number | null }   // 0-based index into the route's waypoints
// event kind gains "waypoint": "reached waypoint 2 of 4"
// ACTIONS gains "start", "resume"; the upload answer is a command_result with action "upload_route"
```

## Review Focus

1. Switching to AUTO right after NAV_TAKEOFF is ACCEPTED, while ArduPilot still reports ON_GROUND (~1.4 s spin-up, seen in L6). Expected: AUTO is accepted because the mission starts with a takeoff item. If the live check shows a refusal, rule on it (e.g. start = GUIDED → arm → AUTO → MAV_CMD_MISSION_START 300) and ledger it.
2. ArduPilot may answer MISSION_COUNT with MISSION_REQUEST (old, float) instead of MISSION_REQUEST_INT. Expected: both are handled the same (Task 2 test).
3. A drone that re-requests an item we already sent (lost item). Expected: we send that item again, upload still succeeds (Task 1 fake-drone test).
4. Link drop or bridge restart. Expected: link drop keeps the known route (a flying drone must still Resume); bridge restart forgets it (route unknown, Start refused until re-upload). Reading the mission back is a stretch goal (spec 8.3).
5. Two screens: one uploads, the other must see the route appear (Task 3 catch-up + publish test).

---

### Task 1: Mission handshake (bridge, pure)

**Files:**
- Create: `bridge/skylink_bridge/mission.py`
- Test: `bridge/tests/test_mission.py` (with a `FakeDrone` that answers like ArduPilot: requests items in order, can drop one item once, ends with an ACK)

**Interfaces:**
- Produces:
  - `MissionItem` dataclass: `seq, frame, command, x: int, y: int, z: float, param1..param4: float = 0`.
  - `mission_items(waypoints: list[dict], home_lat: float, home_lon: float) -> list[MissionItem]`; `FIRST_WP_SEQ = 2`, `TAKEOFF_ALT_M` imported from `commands`.
  - `route_index(seq: int | None, route: list | None) -> int | None` (seq 2 → 0; outside the route → None).
  - `MissionUpload(send_count: Callable[[int], None], send_item: Callable[[MissionItem], None])` with `route: list[dict] | None`, `route_version: int` (bumps on every change), `pending`, and `start(request_id, client_id, waypoints, home_lat, home_lon, now) -> list[dict]`, `on_request(seq, now)`, `on_ack(result: int, now)`, `check_timeouts(now)`, all `-> list[dict]`. Result dicts have the `CommandTracker` shape: `{request_id, client_id, action: "upload_route", result, text}`.
  - Constants: `STEP_TIMEOUT_S = 1.5`, `MAX_RESENDS = 3`, `UPLOAD_TIMEOUT_S = 8.0`.

- [ ] **Step 1: Write the failing tests**
  - `test_items_layout`: 2 waypoints at home (-35.36, 149.16) → 4 items; item 0 frame 0 cmd 16 at home; item 1 cmd 22 frame 6 z 10; items 2–3 cmd 16 frame 6, `x == round(lat*1e7)`, `z == alt_m`.
  - `test_route_index`: `route_index(2, [a, b]) == 0`, `route_index(3, ...) == 1`, `route_index(1, ...) is None`, `route_index(4, ...) is None`, `route_index(2, None) is None`.
  - `test_happy_upload_with_fake_drone`: COUNT 4 sent; FakeDrone pulls 0..3; ACK 0 → one result `accepted`, `route == waypoints`, `route_version == 1`.
  - `test_drone_pulls_items_out_of_order_and_again`: request 0, 1, 1 (re-request) → item 1 sent twice; ACK → accepted.
  - `test_lost_item_is_re_requested`: FakeDrone drops item 2 once and re-requests it → accepted.
  - `test_silence_resends_count_then_last_item`: no request for 1.6 s → COUNT sent again; after item 1, 1.6 s silence → item 1 sent again.
  - `test_three_resends_give_no_answer_and_unknown_route`: with an old accepted route, silence for 4 × 1.5 s → `no_answer` with text naming the item ("drone stopped asking after item 2 of 4"), `route is None`, version bumped.
  - `test_whole_upload_capped`: a drone that keeps re-requesting item 0 forever → `no_answer` at 8 s.
  - `test_refused_ack_names_the_reason`: ACK 14 → `refused`, text `MISSION_DENIED`, `route is None`.
  - `test_second_upload_while_one_runs_is_refused`: result `refused`, text `upload already in progress`; the first goes on.
  - `test_ack_or_request_with_nothing_pending_is_ignored`, `test_request_out_of_range_is_ignored`.
- [ ] **Step 2: Run, expect fail:** `cd bridge && uv run pytest tests/test_mission.py -q` → ImportError.
- [ ] **Step 3: Implement `mission.py`.** Docstring explains the handshake and why the drone pulls (it sets the pace and names the missing item). Result text for refusals: the `MAV_MISSION_RESULT` name without `MAV_`.
- [ ] **Step 4: Run, expect pass:** same command → all pass.

### Task 2: The link hears missions (bridge wiring)

**Files:**
- Modify: `bridge/skylink_bridge/link.py`, `vehicle.py`, `snapshot.py`, `events.py`
- Modify: `bridge/tests/fakes.py` (FakeLink gets a real `MissionUpload` that records `count_sent` / `items_sent`, plus `reached: list`)
- Test: `bridge/tests/test_link.py`, `test_vehicle.py`, `test_snapshot.py`, `test_events.py`

**Interfaces:**
- Consumes: Task 1 `MissionUpload`, `route_index`.
- Produces: `VehicleLink.mission: MissionUpload`; `VehicleLink.reached: list[int]` (drained by the event detector); `VehicleState.mission_seq: int | None`; snapshot `"mission": {"current": route_index(...)}`; event `{"kind": "waypoint", "severity": "info", "text": "reached waypoint {i+1} of {n}"}` for reached seqs inside the route (takeoff item and home skipped).
- `VehicleLink.send_mission_count(count)` / `send_mission_item(item)`: like `send_command`, do nothing while disconnected, ignore OSError. Target = drone sysid, component 1, mission_type 0.

- [ ] **Step 1: Write the failing tests**
  - `test_link`: MISSION_REQUEST_INT(seq 1) and MISSION_REQUEST(seq 1) both reach `mission.on_request` (results land in `command_results`); MISSION_ACK reaches `on_ack`; MISSION_ITEM_REACHED(3) appends 3 to `reached`; `RATES_US` asks MISSION_CURRENT at 1 Hz; a timeout from `mission.check_timeouts` is NOT called by the link (the tick does it, Task 3).
  - `test_vehicle`: MISSION_CURRENT(seq 3) → `mission_seq == 3`.
  - `test_snapshot`: route of 2 points + `mission_seq 3` → `mission == {"current": 1}`; no route → `{"current": None}`.
  - `test_events`: `reached = [1, 2]` with a 2-point route → one event "reached waypoint 1 of 2"; list drained.
- [ ] **Step 2: Run, expect fail:** `cd bridge && uv run pytest -q` → the new tests fail.
- [ ] **Step 3: Implement.** Handle MISSION_REQUEST / _INT / ACK only when `mission_type == 0`.
- [ ] **Step 4: Run, expect pass:** `cd bridge && uv run pytest -q` → all pass.

### Task 3: Upload and start/resume through the bridge (intake, guards, route messages)

**Files:**
- Modify: `bridge/skylink_bridge/intake.py` (`parse_command` → `parse_message`, waypoint checks, `MAX_TEXT = 8192`, `MAX_WAYPOINTS = 50`, `ALT_MIN_M = 2`, `ALT_MAX_M = 120`)
- Modify: `bridge/skylink_bridge/commands.py` (`ACTIONS` + start/resume, `COPTER_MODES["auto"] = 3`, `MODE_NAMES[3] = "AUTO"`, `steps_for`, reason mute = L6 minor 1)
- Modify: `bridge/skylink_bridge/server.py` (Hub: `on_message` callback gets any parsed message; `latest_routes` catch-up; `publish_route(drone_id, text)`)
- Modify: `bridge/skylink_bridge/main.py` (`handle_message`, `_check(link, action)`, upload guard, tick publishes `route` when `mission.route_version` changed, delivers `mission.check_timeouts`)
- Test: `test_intake.py`, `test_commands.py`, `test_server.py`, `test_main.py`

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `parse_message(text) -> (dict | None, str | None)`; an upload dict is `{"type": "upload_route", "request_id", "drone_id", "action": "upload_route", "waypoints": [{lat, lon, alt_m}]}` (floats); `route_message(drone_id, waypoints) -> dict`.

- [ ] **Step 1: Write the failing tests**
  - intake: valid upload passes; each bad case → its error: empty list, 51 points, `alt_m` 1 and 121, lat 91, `true` as a number, NaN (JSON `NaN` literal), 0/0, missing `alt_m`; a 3 KB route passes, 9 KB fails; a bad upload with a good request_id gets `bad_request` with action `upload_route`.
  - commands: `steps_for("start") == [GUIDED, (400,[1,...]), (22,[...,10]), (176,[1,3,...])]`; `steps_for("resume") == [(176,[1,3,...])]`; refusal at step 4 says `step 4/4 (switch to AUTO): ...`; `test_reason_of_a_replaced_refusal_is_not_the_new_ones`: disarm refused (no reason yet) → land starts → text at +0.2 s → land refused later has no reason; text at +0.6 s does count.
  - main: start without a route → refused "no route on this drone: upload one first" and nothing sent; resume ON_GROUND with a route → refused "drone is on the ground: use Start"; start ON_GROUND with a route → GUIDED sent; upload in AUTO in the air → refused with the LOITER text; upload ON_GROUND → MISSION_COUNT n+2 sent; upload with no GPS position → refused "drone has no GPS position yet"; accepted upload → `route` message published once, and a NEW client's catch-up includes it; failed upload → `route` with `waypoints: null` published.
  - server: an `upload_route` reaches the callback; the "bridge error" reply works for it.
- [ ] **Step 2: Run, expect fail:** `cd bridge && uv run pytest -q`.
- [ ] **Step 3: Implement.** Update `tools/ws-client` types only if the build breaks (Task 4 owns it).
- [ ] **Step 4: Run, expect pass:** `cd bridge && uv run pytest -q` → all pass.

### Task 4: Shared TypeScript (`core`) and the test client

**Files:**
- Modify: `packages/core/src/protocol.ts`, `actions.ts`, `geo.ts`, `source.ts`, `index.ts`
- Create: `packages/core/src/check.ts`, `check.test.ts`
- Modify: `tools/ws-client/client.ts`, `format.ts`
- Test: `actions.test.ts`, `geo.test.ts`, `source.test.ts`

**Interfaces:**
- Produces: types from "Protocol additions"; `ScreenMessage = CommandMsg | UploadRouteMsg` (`TelemetrySource.send(msg: ScreenMessage)`); `checkMessage(x: unknown): BridgeMessage | null` (replaces `looksLikeMessage` in LiveSource; deep-checks `command_result` and `route`, passes snapshot/event through as before); `allowedActions(snap, linkOk, hasRoute: boolean)`; `canUploadRoute(snap, linkOk): boolean`; `offsetMeters(lat, lon, north_m, east_m): {lat, lon}`; `demoPatrol(lat, lon): Waypoint[]`.
- `demoPatrol` (Claude's call): rectangle EAST of the drone (homes are 44 m apart north-south, so routes never cross): (N +12, E 20) → (N +12, E 60) → (N −12, E 60) → (N −12, E 20), all at 15 m.

- [ ] **Step 1: Write the failing tests**
  - `allowedActions`: on ground disarmed + route → `arm, start`; armed + route → `disarm, start, takeoff`; no route → same as L6; in the air + route, mode LOITER → `hold, land, resume, rtl`; mode AUTO → no `resume`.
  - `canUploadRoute`: ON_GROUND true; IN_AIR + LOITER true; IN_AIR + AUTO false; no fix false; link not ok false.
  - `offsetMeters(-35, 149, 111.32, 0).lat ≈ -34.999` (1e-6); `demoPatrol` returns 4 points, all alt 15, all east of the center.
  - `checkMessage`: good `route` passes; `route` with a string lat → null; `waypoints: null` passes; `command_result` with result `"maybe"` → null; missing `text` → null; snapshot passes; `[]`, `null`, `{type: 5}` → null.
- [ ] **Step 2: Run, expect fail:** `source ~/.nvm/nvm.sh && nvm use >/dev/null && pnpm -F @skylink/core test`.
- [ ] **Step 3: Implement.** ws-client prints `route` messages (`routeLine`: "drone 2 route: 4 points" / "route unknown").
- [ ] **Step 4: Run, expect pass:** core tests pass; `pnpm typecheck` clean.

### Task 5: Dashboard (store, buttons, map)

**Files:**
- Modify: `web/src/store.ts`, `CommandBar.tsx`, `MapView.tsx`, `fixtures.ts`, `styles.css`
- Create: `web/src/routelayers.ts`, `routelayers.test.ts`
- Test: `store.test.ts`

**Interfaces:**
- Consumes: Task 4.
- Produces: `FleetState.routes: Record<number, Waypoint[] | null>`; `CommandView.action: Action | "upload_route"`; `uploadRoute(droneId, waypoints)` (same pattern as `sendCommand`); `routeLinesGeoJSON(s)`, `routePointsGeoJSON(s)` (properties `n` = 1-based number, `current: boolean`).
- Buttons (copy): `Start route`, `Resume route`, `Upload demo patrol`. Hints under the buttons (user: "Need to tell users about that"): no route → "No route on this drone yet. Upload one to use Start and Resume."; upload not allowed in the air → "Routes change only on the ground or while holding."
- Map: route lines (dashed, per drone), point circles, current point bigger and yellow; numbers as text only when the style has `glyphs` (the blank fallback style has none).

- [ ] **Step 1: Write the failing tests**
  - store: a `route` message sets `routes[2]`; `waypoints: null` sets null; upload answers show as `Upload route: accepted` (`commandLine`).
  - routelayers: 2 drones, one route of 3 points with `mission.current = 1` → 1 line, 3 points, `n` 1..3, only point 2 `current`.
- [ ] **Step 2: Run, expect fail:** `pnpm -F @skylink/web test`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run, expect pass:** `pnpm -F @skylink/web test` + typecheck clean.

### Task 6: Docs and live check

**Files:**
- Modify: `docs/protocol.md` (upload_route, route, snapshot.mission, event waypoint, start/resume, the guards and their texts, the handshake in 6 lines)

- [ ] **Step 1:** Update `docs/protocol.md`.
- [ ] **Step 2: All tests:** `cd bridge && uv run pytest -q`; `pnpm test`; `pnpm typecheck` → all green.
- [ ] **Step 3: Live check (SITL + bridge + Vite):** drone 2 on the ground: Start disabled with the hint → Upload demo patrol → "Upload route: accepted", route drawn → Start → takes off, flies in AUTO, current point moves, "reached waypoint n of 4" events → Hold → Resume → continues → Return home → lands. Also: upload while flying AUTO → refused with the LOITER text; `ws-client start 2 start` on a fresh bridge → "no route on this drone".
- [ ] **Step 4:** Show the user the message + files; commit only after approval (one lesson commit, includes the spec change).
