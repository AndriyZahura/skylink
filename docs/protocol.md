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
  link:     { connected: boolean; loss_percent: number | null;
              heartbeat_age_s: number | null; status: string };
};
```

Rules:
- `null` = not known (yet). Never a fake value like 0 or −1.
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
- A drone that has never sent anything gets no snapshot (`drone_id` is its
  sysid, and that is unknown until its first message).

### `event`: something changed

```ts
type DroneEvent = {
  type: "event";
  ts: number;
  drone_id: number;
  kind: "link_lost" | "link_restored" | "mode" | "armed" | "disarmed" | "system_status" | "statustext"
      | "command";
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

## Screen → bridge

### `command`: do something

```ts
type CommandMsg = {
  type: "command";
  request_id: string;   // 1–64 chars, made by the client; the answer carries it back
  drone_id: number;
  action: "arm" | "disarm" | "takeoff" | "hold" | "rtl" | "land";
};
```

| action | MAVLink sent (COMMAND_LONG) |
|---|---|
| `arm` | DO_SET_MODE (176) GUIDED, then on ACCEPTED ARM_DISARM (400) param1 1 (never forced). ArduPilot won't arm in RTL or LAND, where a drone sits after landing |
| `disarm` | ARM_DISARM (400), param1 0 (never forced) |
| `takeoff` | DO_SET_MODE (176) GUIDED, then on ACCEPTED NAV_TAKEOFF (22) to 10 m |
| `hold` / `rtl` / `land` | DO_SET_MODE (176) LOITER / RTL / LAND |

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
- One pending command per drone. A new one replaces it, and the old one is
  answered `superseded` ("last command wins").
- A message bigger than 1 KB, not JSON, or with a wrong field gets `bad_request`
  if it has a usable `request_id`, else it is skipped. It never reaches a drone.

## Bridge → the asking screen only

### `command_result`: how a command ended

```ts
type CommandResult = {
  type: "command_result";
  request_id: string;
  drone_id: number | null;   // null only in a bad_request with a bad drone_id
  action: string;            // "" in a bad_request with a bad action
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

`upload_route` and `chaos`: coming in Lessons 7 and 9.
