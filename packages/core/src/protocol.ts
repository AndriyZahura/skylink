// Messages between the bridge and screens. Source of truth: docs/protocol.md.
// Shared by every client (dashboard, test client, Step 2 tablet app).

/** The drone's own answer to "where am I?" (MAVLink EXTENDED_SYS_STATE). */
export type LandedState = "ON_GROUND" | "TAKEOFF" | "IN_AIR" | "LANDING";

export type Snapshot = {
  type: "snapshot";
  seq: number;       // per drone; a gap = a missed message
  ts: number;        // wall-clock ms when the bridge made it
  drone_id: number;  // the copter's MAVLink sysid
  status: {
    sysid: number | null;
    vehicle_type: string | null;
    mode: string | null;
    armed: boolean | null;
    system_status: string | null;
    landed_state: LandedState | null; // null = the drone hasn't told us
  };
  position: {
    lat: number | null;
    lon: number | null;
    alt_m: number | null;
    heading_deg: number | null;
    groundspeed_ms: number | null;
    climb_ms: number | null;
  };
  attitude: { roll_deg: number | null; pitch_deg: number | null; yaw_deg: number | null };
  battery: { pct: number | null; volts: number | null };
  gps: { fix: string | null; sats: number | null };
  /** current: index into this drone's route (the `route` message); null = not flying to a route point. */
  mission: { current: number | null };
  link: {
    connected: boolean;
    loss_percent: number | null;   // null while disconnected
    heartbeat_age_s: number | null;
    status: string;
    /** The bridge's test switch for this drone (Lesson 10): 0, 0 = off. */
    chaos: { drop_percent: number; cut_left_s: number };
  };
};

export type DroneEvent = {
  type: "event";
  ts: number;
  drone_id: number;
  kind:
    | "link_lost"
    | "link_restored"
    | "mode"
    | "armed"
    | "disarmed"
    | "system_status"
    | "statustext"
    | "command"
    | "waypoint";
  severity: "info" | "warning" | "critical";
  text: string;
};

export const ACTIONS = ["arm", "disarm", "takeoff", "hold", "rtl", "land", "start", "resume"] as const;
export type Action = (typeof ACTIONS)[number];

/** Screen -> bridge. */
export type CommandMsg = {
  type: "command";
  request_id: string; // 1-64 chars; the answer carries it back
  drone_id: number;
  action: Action;
};

/** One route point. alt_m is above home, not above sea level. */
export type Waypoint = { lat: number; lon: number; alt_m: number };

/** Screen -> bridge. The answer is a command_result with action "upload_route". */
export type UploadRouteMsg = {
  type: "upload_route";
  request_id: string;
  drone_id: number;
  waypoints: Waypoint[]; // 1-50 points, alt_m 2-120
};

/** Screen -> bridge (Lesson 10): make this drone's MAVLink link bad on purpose. Each message
 *  sets the whole switch; 0, 0 = off. The answer is a command_result with action "chaos". */
export type ChaosMsg = {
  type: "chaos";
  request_id: string;
  drone_id: number;
  drop_percent: number; // whole number 0-100
  cut_s: number; // 0-60; 0 = no cut
};

export type ScreenMessage = CommandMsg | UploadRouteMsg | ChaosMsg;

export const COMMAND_RESULTS = [
  "accepted", "refused", "no_answer", "superseded", "bad_request", "unknown_drone", "error",
] as const;

/** Bridge -> only the screen that sent the command (or upload). */
export type CommandResult = {
  type: "command_result";
  request_id: string;
  drone_id: number | null; // null only in a bad_request with a bad drone_id
  action: string; // an Action, "upload_route", "chaos", or "" in a bad_request with a bad action
  result: (typeof COMMAND_RESULTS)[number];
  text: string; // e.g. "FAILED: Arm: Throttle too high"
};

/** Bridge -> everyone: the last route this drone ACCEPTED. Sent on connect and on every change.
 *  null = unknown (a failed upload: we can't say what the drone holds). */
export type RouteMsg = { type: "route"; drone_id: number; waypoints: Waypoint[] | null };

export type BridgeMessage = Snapshot | DroneEvent | CommandResult | RouteMsg;
