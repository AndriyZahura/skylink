# Bridge ↔ screen protocol (JSON over WebSocket)

The bridge runs the WebSocket server. The dashboard, the tablet app and test
clients connect to it.

- Endpoint: `ws://127.0.0.1:8765` (env `SKYLINK_WS_PORT`). Localhost only.
- One JSON object per WebSocket message. Field `type` says which kind it is.
- Wall-clock time (`ts`) is Unix time in milliseconds, set by the bridge.

## Bridge → screen

### `snapshot`: one drone's full state

Sent for every drone 5 times a second, also while its link is down.
A client that connects gets every drone's latest snapshot at once.

```ts
type Snapshot = {
  type: "snapshot";
  seq: number;       // per drone: 0 at bridge start, +1 per snapshot. A gap = a missed message.
  ts: number;        // wall-clock ms when the bridge made it
  drone_id: number;  // the copter's MAVLink sysid
  status:   { sysid: number | null; vehicle_type: string | null; mode: string | null;
              armed: boolean | null; system_status: string | null;
              landed_state: "ON_GROUND" | "TAKEOFF" | "IN_AIR" | "LANDING" | null };
  position: { lat: number | null; lon: number | null; alt_m: number | null;
              heading_deg: number | null; groundspeed_ms: number | null; climb_ms: number | null };
  attitude: { roll_deg: number | null; pitch_deg: number | null; yaw_deg: number | null };
  battery:  { pct: number | null; volts: number | null };
  gps:      { fix: string | null; sats: number | null };
  mission:  { current: number | null };   // index into this drone's `route` (0 = first point)
  link:     { connected: boolean; loss_percent: number | null;
              heartbeat_age_s: number | null; status: string;
              chaos: { drop_percent: number; cut_left_s: number } };   // Lesson 10; 0, 0 = off
};
```

Rules:
- `null` = not known (yet). Never a fake value like 0 or −1.
- Coordinates: latitude first everywhere (`lat, lon`), like MAVLink. The one
  exception is GeoJSON arrays inside the dashboard's map code, which are `[lon, lat]`
  (x before y). Decided after the Lesson 7 seeded bug (user, 2026-12-07).
- `alt_m` is above home. `heading_deg` 0–360. Speeds in m/s.
- Strings come from MAVLink names without the prefix: `vehicle_type` "QUADROTOR",
  `mode` "LOITER", `system_status` (MAV_STATE) "STANDBY" / "ACTIVE" / "CRITICAL"…,
  `gps.fix` "none" / "nofix" / "2D" / "3D" / "DGPS" / "RTKf" / "RTK".
- `landed_state` is the drone's own answer to "where am I?" (EXTENDED_SYS_STATE,
  asked at 2 Hz). `null` until it arrives, and when the drone says UNDEFINED.
- `link.connected` is true while data flows. It turns false at once when the
  TCP link drops, or after 5 s with no data on an open link. While it is false:
  `loss_percent` is `null`, `heartbeat_age_s` keeps growing, and every other
  group keeps its last known value (the last place the drone was seen).
- `mission.current` is the route point the drone is flying to (MISSION_CURRENT, asked
  at 1 Hz), as an index into the `route` message's `waypoints`. `null` while it flies
  to no route point (the take off, no known route).
- `link.chaos` is the test switch the bridge applies to this drone's incoming MAVLink
  (see `chaos` below): the % of packets it throws away, and the seconds left of a full cut.
- A drone that has never sent anything gets no snapshot (`drone_id` is its
  sysid, and that is unknown until its first message).

### `event`: something changed

```ts
type DroneEvent = {
  type: "event";
  ts: number;
  drone_id: number;
  kind: "link_lost" | "link_restored" | "mode" | "armed" | "disarmed" | "system_status" | "statustext"
      | "command" | "waypoint";   // waypoint: "reached waypoint 2 of 4" (MISSION_ITEM_REACHED)
  severity: "info" | "warning" | "critical";
  text: string;      // ready to show, e.g. "mode STABILIZE → LOITER"
};
```

| kind | when | severity |
|---|---|---|
| `link_lost` | data stops (once per outage) | warning |
| `link_restored` | data flows again (not just a TCP connect) | info |
| `mode` | flight mode changes | info |
| `armed` / `disarmed` | arming changes | info |
| `system_status` | MAV_STATE changes | critical for CRITICAL, EMERGENCY, FLIGHT_TERMINATION; else info |
| `statustext` | the autopilot sends a text (STATUSTEXT) | MAV_SEVERITY 0–2 critical, 3–4 warning, 5–7 info |
| `command` | a command finished, any client's, e.g. "takeoff (client #2): accepted" | info for accepted / superseded; else warning |

No event on the first message from a drone; that only sets the starting point.
Events are not replayed to clients that connect later.

### `route`: the route a drone accepted

```ts
type Waypoint = { lat: number; lon: number; alt_m: number };   // alt_m above home
type RouteMsg = { type: "route"; drone_id: number; waypoints: Waypoint[] | null };
```

- Sent to everyone when a drone ACCEPTS an upload, and to each new client at once
  (a page reload or a second screen sees routes already flying).
- `waypoints: null` = unknown: the last upload failed, so we can't say what the
  drone holds. Start is refused until an upload succeeds.
- No `route` for a drone = nothing uploaded since the bridge started. The bridge
  doesn't read the mission back from the drone (stretch goal), so after a bridge
  restart the route must be uploaded again.

## Screen → bridge

### `command`: do something

```ts
type CommandMsg = {
  type: "command";
  request_id: string;   // 1–64 chars, made by the client; the answer carries it back
  drone_id: number;
  action: "arm" | "disarm" | "takeoff" | "hold" | "rtl" | "land" | "start" | "resume";
};
```

| action | MAVLink sent (COMMAND_LONG) |
|---|---|
| `arm` | DO_SET_MODE (176) GUIDED, then on ACCEPTED ARM_DISARM (400) param1 1 (never forced). ArduPilot won't arm in RTL or LAND, where a drone sits after landing |
| `disarm` | ARM_DISARM (400), param1 0 (never forced) |
| `takeoff` | DO_SET_MODE (176) GUIDED, then on ACCEPTED NAV_TAKEOFF (22) to 10 m |
| `hold` | DO_SET_MODE (176) GUIDED: stop and keep position and height. Not LOITER: LOITER takes its height from the pilot's throttle stick, and with no radio the drone sinks and lands |
| `rtl` / `land` | DO_SET_MODE (176) RTL / LAND |
| `start` | GUIDED, then ARM, then NAV_TAKEOFF to 10 m, then DO_SET_MODE AUTO (fly the route) |
| `resume` | DO_SET_MODE (176) AUTO: the drone goes on from the point it was flying to |

- The bridge matches the drone's COMMAND_ACK by command id. IN_PROGRESS keeps
  waiting. No answer within 3 s (per step) → `no_answer`.
- The reason for a refusal is the drone's first STATUSTEXT (WARNING or worse) that
  arrives after that step was sent. ArduPilot often sends it just after the ACK, so
  on a refusal the bridge waits up to 0.5 s for it before it answers.
- Two-step commands (arm, takeoff) say which step stopped them, e.g.
  "step 2/2 (take off): FAILED". Steps before it DID happen; nothing is undone
  (an undo is one more command that can fail).
- `arm` and `takeoff` start by switching to GUIDED. The bridge refuses them (for
  every client) unless the drone says `landed_state` ON_GROUND: "drone is not on
  the ground". That refusal leaves any pending command running.
- `start` and `resume` need a known route: "no route on this drone: upload one
  first" (user, 2026-12-07: never start without knowing what). `start` also needs
  ON_GROUND (it starts with GUIDED). `resume` is refused on the ground: "drone is
  on the ground: use Start".
- One pending command per drone. A new one replaces it, and the old one is
  answered `superseded` ("last command wins"). If the old one was refused and its
  reason hadn't come yet, texts in the next 0.5 s are not taken as the new one's
  reason: they most likely belong to the old one.
- A message bigger than 8 KB, not JSON, or with a wrong field gets `bad_request`
  if it has a usable `request_id`, else it is skipped. It never reaches a drone.

### `upload_route`: give a drone a route

```ts
type UploadRouteMsg = {
  type: "upload_route";
  request_id: string;
  drone_id: number;
  waypoints: Waypoint[];   // 1–50 points; lat −90..90, lon −180..180, not 0/0; alt_m 2–120
};
```

The answer is a `command_result` with `action: "upload_route"`. If accepted, a
`route` message goes to everyone.

The bridge refuses an upload unless the drone is ON_GROUND or holding (GUIDED and IN_AIR; routes
never change under a drone flying one, spec 8.4), or when it has no GPS position.
A drone whose link is down is refused at once ("link is down"): the upload could
only time out, and a failed upload would forget the route we know.
A second upload while one runs is refused ("upload already in progress").
Start/Resume and an upload never overlap on one drone (the drone rewrites its
mission item by item, so AUTO mid-upload would fly half old, half new):
- `start` / `resume` during an upload: "route upload in progress: wait for it";
- an upload while `start` / `resume` runs: "start is running: wait for it";
- an upload while the drone is armed in AUTO (also the ~1 s after Start when it
  still says ON_GROUND): "drone is flying its route: Hold first".

What the drone gets: item 0 = home slot (ArduPilot overwrites it), item 1 = take
off to 10 m, items 2… = one NAV_WAYPOINT per point, altitudes above home. The
MAVLink handshake:

1. Bridge → MISSION_COUNT (number of items).
2. Drone → MISSION_REQUEST_INT (item i). The drone pulls: it sets the pace and
   names the exact item it is missing, so a lost item costs one repeat.
3. Bridge → MISSION_ITEM_INT (item i). Repeat 2–3 until the drone has them all.
4. Drone → MISSION_ACK: accepted, or the reason (e.g. `MISSION_DENIED` → `refused`).
   `MISSION_INVALID_SEQUENCE` is ignored: it means our repeat crossed the drone's
   next request, and the drone simply asks again.
5. Quiet for 1.5 s → the bridge repeats its last message; 3 repeats in a row, or
   8 s in all → `no_answer`, with the text in route points ("drone stopped asking
   after point 2 of 4", "…after the take off item"). A failed upload makes the
   route unknown (`null`).
6. After an accepted upload the bridge sets the drone's current item
   (DO_SET_MISSION_CURRENT), so the new route is flown from its start (spec 8.4).
   In the air (holding): point 1, so Resume goes there. On the ground: the take off
   item, because ArduPilot enters AUTO on the ground only at a take off ("Auto:
   Missing Takeoff Cmd"); Start climbs, then flies to point 1.

The route editor (Lesson 8) is page-only until an upload is accepted: drawing,
moving, deleting, Clear and Cancel send nothing to the bridge.

## Bridge → the asking screen only

### `command_result`: how a command ended

```ts
type CommandResult = {
  type: "command_result";
  request_id: string;
  drone_id: number | null;   // null only in a bad_request with a bad drone_id
  action: string;            // an action, "upload_route", or "" in a bad_request with a bad action
  result: "accepted" | "refused" | "no_answer" | "superseded" | "bad_request" | "unknown_drone"
        | "error";           // error: the bridge itself failed while handling it
  text: string;              // refused: MAV_RESULT name + the drone's reason, e.g.
                             // "FAILED: Arm: RTL mode not armable"
};
```

Every other client sees the same outcome as an `event` of kind `command`.

## Who may connect

The bridge listens on 127.0.0.1 only. It also checks the Origin header, because
any web page open in the browser could open `ws://127.0.0.1:8765`. Allowed:
`http://127.0.0.1:5173`, `http://localhost:5173`, no Origin at all (Node tools),
and the comma list in env `SKYLINK_ORIGINS`. Anything else gets HTTP 403.

## Screen → bridge: `chaos` (Lesson 10)

A test switch: make one drone's MAVLink link bad on purpose, so alerts can be seen.
Over TCP on one machine nothing is ever lost (TCP re-sends), so the bridge throws
packets away itself, **before** it counts them: the link quality math sees real gaps.

```ts
type ChaosMsg = {
  type: "chaos";
  request_id: string;
  drone_id: number;
  drop_percent: number;   // whole number 0-100: throw away this % of incoming packets
  cut_s: number;          // 0-60: drop everything for this many seconds, from now. 0 = no cut
};
```

Each message sets the whole switch: `{drop_percent: 0, cut_s: 0}` turns it off.
The answer is a `command_result` with action `"chaos"` (accepted, bad_request or
unknown_drone), and everyone sees it as an event of kind `command`.

A cut does not make the bridge reconnect: packets still arrive on the socket, so the
5 s silence rule does not fire. What the operator sees is a growing heartbeat age.
Only incoming packets are dropped; commands still go out (their answers may be lost).

## Recordings (Lesson 11)

The bridge records a run when started with `SKYLINK_RECORD=<folder>`
(e.g. `SKYLINK_RECORD=../demo/runs uv run bridge`). One folder per run, named by its
start time:

- `bridge.jsonl`: line 1 is a header, then one line per message sent to every screen
  (snapshot, event, route), exactly as sent. `command_result` is not recorded: it goes
  to one screen only, and a replay has no one who asked.

  ```ts
  type RunHeader = { skylink_recording: 1; started: string /* ISO, UTC */; started_ms: number };
  type Line = { t: number /* s since the run started, monotonic, 3 decimals */; msg: BridgeMessage };
  ```
- `port-<N>.tlog`: raw MAVLink from that copter (pymavlink's tlog: 8-byte time + packet),
  for QGroundControl / Mission Planner. Packets thrown away by the chaos switch are
  still in it: the tlog is what reached the socket.

`uv run cut-recording <run folder> 1=grid-survey ...` cuts a run into clips for the
public page, one per (drone, flight), armed to disarmed plus 3 s each side:

- `web/public/recordings/<name>.jsonl`: a clip header, then that drone's lines only,
  `t` starting at 0. A route sent before the clip starts is put first, at `t = 0`, so
  the page can draw the line; a route sent inside the clip stays where it was.

  ```ts
  type ClipHeader = { skylink_recording: 1; name: string; drone_id: number; duration_s: number;
                      points: number; from_run: string; started_ms: number };
  ```
- `web/public/recordings/index.json`: `{ recordings: [{ file, name, drone_id, duration_s, points }] }`.
- The run's tlogs are copied to `demo/tlog/<run>/`.
