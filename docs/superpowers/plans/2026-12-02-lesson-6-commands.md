# Lesson 6: Commands from the browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** From the dashboard, an operator arms a drone, takes off to 10 m, holds, returns home and lands. Every command gets an answer: accepted, refused with ArduPilot's reason, or "no answer".

**Architecture:** The browser sends a `command` over the same WebSocket. The bridge checks its shape, finds the drone, and hands it to that drone's `CommandTracker`. The tracker sends MAVLink COMMAND_LONGs, matches COMMAND_ACKs by command id, and times out after 3 s. Results go back to the client that asked (`command_result`), and every command also becomes an `event` for everyone. The bridge only accepts WebSocket connections from our dashboard's Origin. In the browser, `allowedActions()` in `core` decides which buttons are enabled; the bridge and ArduPilot still check everything.

**Tech Stack:** Python bridge (pymavlink, websockets 17), TS `core` + React web (Vitest).

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (8.2 commands, 8.3 several clients), `docs/protocol.md`

## Global Constraints

- Actions (exact names): `arm`, `disarm`, `takeoff`, `hold`, `rtl`, `land`. `start` / `resume` (need a route) move to Lesson 7 (proposed on the card).
- MAVLink: arm/disarm = `MAV_CMD_COMPONENT_ARM_DISARM` (400), param1 1/0, never forced. Modes = `MAV_CMD_DO_SET_MODE` (176), param1 1 (custom mode), param2 Copter mode: GUIDED 4, LOITER 5, RTL 6, LAND 9. Takeoff = DO_SET_MODE GUIDED, then on ACCEPTED `MAV_CMD_NAV_TAKEOFF` (22) with param7 = 10 m.
- An ACK matches the pending command with the same command id on the same drone. Other ACKs (e.g. 511 for rate requests) are ignored. `IN_PROGRESS` keeps waiting. Timeout 3 s per step → `no_answer`.
- One pending command per drone. A new command replaces the pending one ("last command wins", spec 8.3): the old one is answered `superseded`.
- A refusal's text = the MAV_RESULT name plus the drone's last STATUSTEXT from the last 2 s, if any (that's where ArduPilot says why, e.g. "Arm: Throttle too high").
- Origin allow-list: `http://127.0.0.1:5173`, `http://localhost:5173`, and no Origin header (Node tools). Extra origins via env `SKYLINK_ORIGINS` (comma list). Others get HTTP 403.
- `command_result` goes only to the client that sent the command. The `event` (kind `command`) goes to everyone and names the client (`client #3`).
- Carry-overs: LiveSource listeners ignore a stopped or replaced socket; LiveSource skips messages that aren't objects with a string `type`.
- Claude writes all code; the user predicts, then reads and explains. One seeded bug, findable from code + screen.
- Commits only after the user approves; no Claude attribution lines.

### Protocol additions (Claude's call)

```ts
// browser -> bridge
type CommandMsg = { type: "command"; request_id: string; drone_id: number;
                    action: "arm" | "disarm" | "takeoff" | "hold" | "rtl" | "land" };
// bridge -> the asking browser only
type CommandResult = { type: "command_result"; request_id: string; drone_id: number; action: string;
                       result: "accepted" | "refused" | "no_answer" | "superseded" | "bad_request" | "unknown_drone";
                       text: string };
// event kind "command" is added to DroneEvent.kind
```

## Review Focus

1. Two commands quickly (takeoff, then land at once): the first is answered `superseded`, the drone lands, nothing hangs.
2. An ACK for a different command id (511 from a rate request, or a late ACK) never completes the pending command.
3. The link drops while a command is pending: the client still gets an answer (`no_answer` after 3 s), never silence.
4. Garbage from a client (not JSON, wrong types, huge strings, unknown action, unknown drone): an answer or a quiet skip, never a crash, never a MAVLink send.
5. A page on another origin connects to ws://127.0.0.1:8765: refused before any message is read.

---

### Task 1: Bridge command tracker

**Files:**
- Create: `bridge/skylink_bridge/commands.py`, `bridge/tests/test_commands.py`
- Modify: `bridge/skylink_bridge/link.py` (route COMMAND_ACK to the tracker, remember the last STATUSTEXT with time, `send_command(cmd, params)`)

**Interfaces:**
- Produces:
  - `ACTIONS = ("arm", "disarm", "takeoff", "hold", "rtl", "land")`
  - `class CommandTracker(send: Callable[[int, list[float]], None])` — `send(command_id, [p1..p7])`.
    - `start(action: str, request_id: str, client_id: int, now: float) -> list[dict]` — sends step 1, returns results to deliver now (a `superseded` one if something was pending).
    - `on_ack(command: int, result: int, now: float, last_text: str | None) -> list[dict]`
    - `check_timeouts(now: float) -> list[dict]`
    - Result dicts: `{"request_id", "client_id", "action", "result", "text"}` (drone_id added by the caller).
  - `VehicleLink.commands: CommandTracker`, `VehicleLink.command_results: list[dict]` (filled from `_read`, drained by the tick), `VehicleLink.last_statustext: tuple[float, str] | None`.

- [ ] **Step 1: Write failing tests** (`send` is a list-appending fake).
  - `test_arm_sends_400_and_accepts`: start arm → sent `(400, [1,0,0,0,0,0,0])`; `on_ack(400, 0)` → one result `accepted`.
  - `test_refused_carries_reason`: start arm; `on_ack(400, 4, last_text="Arm: Throttle too high")` → `refused`, text contains `FAILED` and `Throttle too high`.
  - `test_other_ack_is_ignored`: start arm; `on_ack(511, 0)` → `[]`, still pending; then 400 → accepted.
  - `test_in_progress_keeps_waiting`: `on_ack(400, 5)` → `[]`; then 0 → accepted.
  - `test_timeout_gives_no_answer`: start at t=0; `check_timeouts(2.9)` → `[]`; `check_timeouts(3.1)` → `no_answer`.
  - `test_takeoff_is_two_steps`: start takeoff → sent `(176, [1,4,...])`; ack 176 ok → sent `(22, [0,0,0,0,0,0,10])`, no result yet; ack 22 ok → accepted.
  - `test_takeoff_stops_if_guided_refused`: ack 176 denied → refused; nothing more sent.
  - `test_new_command_supersedes`: start takeoff (request a); start land (request b) → result for a `superseded`; sent `(176, [1,9,...])`; ack 176 ok → b accepted.
  - `test_modes`: hold/rtl/land send 176 with modes 5/6/9; disarm sends 400 with param1 0.
- [ ] **Step 2: Run** `uv run pytest -q` → new tests FAIL. **Step 3:** implement `commands.py`, wire into `link.py`. **Step 4:** → all pass.

### Task 2: Server: Origin check, command intake, results

**Files:**
- Create: `bridge/skylink_bridge/intake.py`, `bridge/tests/test_intake.py`
- Modify: `bridge/skylink_bridge/server.py`, `bridge/skylink_bridge/main.py`, `bridge/tests/test_server.py`, `bridge/tests/test_main.py`, `docs/protocol.md`

**Interfaces:**
- Consumes: `CommandTracker`, `ACTIONS`, `VehicleLink.command_results` (Task 1).
- Produces:
  - `parse_command(text: str) -> tuple[dict | None, str | None]` — `(command, None)` or `(None, error)`; `request_id` is a non-empty str ≤ 64 chars, `drone_id` an int (not bool), `action` in ACTIONS, total text ≤ 1 KB.
  - `Hub(on_command: Callable[[dict, int], None] | None)`; each connection gets `client_id: int` (1, 2, …); `send_to(client_id: int, text: str)`.
  - `allowed_origins() -> list[str | None]` from the defaults + `SKYLINK_ORIGINS`; passed to `serve(..., origins=...)`.
  - `tick` also drains each link's `command_results` → `hub.send_to(client_id, command_result)` + `hub.publish(event kind "command")`, and calls `link.commands.check_timeouts(now)`.

- [ ] **Step 1: Write failing tests.**
  - `test_intake.py`: valid command parses; not JSON / array / missing field / `drone_id: true` / `drone_id: "2"` / unknown action / 65-char request_id / 2 KB text → error, never an exception.
  - `test_server.py`: `test_foreign_origin_is_refused` (connect with `origin="http://evil.example"` → handshake fails with 403); `test_no_origin_is_allowed` (plain Node-style client connects); `test_command_reaches_callback_with_client_id`; `test_bad_command_gets_bad_request_only_to_sender` (if it had a request_id) and no callback.
  - `test_main.py`: `test_unknown_drone_answers_unknown_drone`; `test_tick_delivers_result_to_sender_and_event_to_all`.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** → all pass. **Step 5:** `docs/protocol.md`: the two new messages, the `command` event kind, the Origin rule.

### Task 3: Core: sending, button rules, carry-overs

**Files:**
- Modify: `packages/core/src/protocol.ts` (CommandMsg, CommandResult, Action, event kind `command`, `BridgeMessage` includes CommandResult)
- Modify: `packages/core/src/source.ts` (+ tests): `send(msg: CommandMsg): boolean` on `TelemetrySource`/`LiveSource` (false when not open); listeners ignore a stopped/replaced socket; skip non-object / no string `type`.
- Create: `packages/core/src/actions.ts`, `packages/core/src/actions.test.ts`

**Interfaces:**
- Produces: `allowedActions(snap: Snapshot, linkOk: boolean): Set<Action>` — none when `!linkOk`. Disarmed: `arm`. Armed and `alt_m < 1` (on the ground): `disarm`, `takeoff`. Armed and `alt_m >= 1` (flying): `hold`, `rtl`, `land`. `alt_m` null → treat as on the ground.

- [ ] **Step 1: Write failing tests** for `allowedActions` (each row above, plus link not ok → empty) and LiveSource (`send` before open → false; after open → socket.send called with JSON; old socket's message after reconnect ignored; `"null"` and `"42"` skipped).
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** → PASS.

### Task 4: Web: command bar

**Files:**
- Modify: `web/src/store.ts` (+ test): `commands: Record<string, { drone_id, action, status: "pending" | CommandResult["result"], text }>`; input `{kind: "sent", ...}`; `command_result` message updates it.
- Create: `web/src/CommandBar.tsx`; modify `web/src/DetailPanel.tsx`, `web/src/main.tsx` (keep the source to send), `web/src/styles.css`

**Interfaces:**
- Produces: `sendCommand(droneId: number, action: Action): void` in `store.ts` (makes `request_id` with `crypto.randomUUID()`, records "pending", calls `source.send`; if `send` returns false → status `no_answer`, text "not connected").

- [ ] **Step 1: Write failing store tests:** `sent` → pending; `command_result` → status + text; result for an unknown request_id ignored.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement; buttons labelled Arm, Disarm, Take off (10 m), Hold, Return home, Land; disabled per `allowedActions`; under them the drone's latest command: "Take off: accepted" / "Arm: refused (FAILED, Arm: Throttle too high)" / "…: no answer". **Step 4:** `pnpm test && pnpm typecheck` → PASS.

### Task 5: Live check (predict first)

- [ ] **Step 1 (user predicts):** what happens when you press Take off on a disarmed drone (the button is disabled; so we also send it from the test client to see the bridge/ArduPilot answer), and when you press Arm and then wait 15 s?
- [ ] **Step 2:** drone 2: Arm → accepted; Take off → altitude climbs to ~10 m, horizon moves; Hold → LOITER; Return home → RTL, it lands and disarms by itself.
- [ ] **Step 3 (Review Focus 1):** Take off, then Land at once → first `superseded`, drone lands.
- [ ] **Step 4 (Review Focus 5):** from the browser console of another origin (e.g. `https://example.com` tab), `new WebSocket("ws://127.0.0.1:8765")` → refused.

### Task 6: Reading round, review, commit

- [ ] **Step 1:** seeded bug (code + screen findable), user finds it; revert.
- [ ] **Step 2:** user explains: ACK matching + timeout, the Origin check, `allowedActions`, and "which part / why does it exist / what does it NOT do" for `commands.py`, `intake.py`, `actions.ts`, `CommandBar.tsx`.
- [ ] **Step 3:** fresh reviewer (opus, effort high); fix Critical/Important test-first.
- [ ] **Step 4: Commit** (after user approval): `feat: commands from the dashboard (arm, takeoff, hold, RTL, land)`.
