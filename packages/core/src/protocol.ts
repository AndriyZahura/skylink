// Messages from the bridge. Source of truth: docs/protocol.md.
// Shared by every client (dashboard, test client, Step 2 tablet app).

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
  kind: "link_lost" | "link_restored" | "mode" | "armed" | "disarmed" | "system_status" | "statustext";
  severity: "info" | "warning" | "critical";
  text: string;
};

export type BridgeMessage = Snapshot | DroneEvent;
