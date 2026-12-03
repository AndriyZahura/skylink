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
  link: {
    connected: boolean;
    loss_percent: number | null;   // null while disconnected
    heartbeat_age_s: number | null;
    status: string;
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
    | "command";
  severity: "info" | "warning" | "critical";
  text: string;
};

export const ACTIONS = ["arm", "disarm", "takeoff", "hold", "rtl", "land"] as const;
export type Action = (typeof ACTIONS)[number];

/** Screen -> bridge. */
export type CommandMsg = {
  type: "command";
  request_id: string; // 1-64 chars; the answer carries it back
  drone_id: number;
  action: Action;
};

/** Bridge -> only the screen that sent the command. */
export type CommandResult = {
  type: "command_result";
  request_id: string;
  drone_id: number | null; // null only in a bad_request with a bad drone_id
  action: string; // "" in a bad_request with a bad action
  result: "accepted" | "refused" | "no_answer" | "superseded" | "bad_request" | "unknown_drone" | "error";
  text: string; // e.g. "FAILED: Arm: Throttle too high"
};

export type BridgeMessage = Snapshot | DroneEvent | CommandResult;
