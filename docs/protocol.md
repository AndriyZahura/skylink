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

Rules:
- `null` = not known (yet). Never a fake value like 0 or −1.
- `alt_m` is above home. `heading_deg` 0–360. Speeds in m/s.
- Strings come from MAVLink names without the prefix: `vehicle_type` "QUADROTOR",
  `mode` "LOITER", `system_status` (MAV_STATE) "STANDBY" / "ACTIVE" / "CRITICAL"…,
  `gps.fix` "none" / "nofix" / "2D" / "3D" / "DGPS" / "RTKf" / "RTK".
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
  kind: "link_lost" | "link_restored" | "mode" | "armed" | "disarmed" | "system_status" | "statustext";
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

No event on the first message from a drone; that only sets the starting point.
Events are not replayed to clients that connect later.

## Screen → bridge

`command`, `upload_route`, `chaos`: coming in Lessons 6, 7 and 9. Until then the
bridge ignores anything a client sends.
