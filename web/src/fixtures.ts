// Test-only: a full snapshot with sensible defaults.
import type { Snapshot } from "@skylink/core";

export function snap(droneId: number, seq: number, lat: number | null = -35.36, lon: number | null = 149.16): Snapshot {
  return {
    type: "snapshot", seq, ts: 1_700_000_000_000 + seq * 200, drone_id: droneId,
    status: { sysid: droneId, vehicle_type: "QUADROTOR", mode: "STABILIZE", armed: false, system_status: "STANDBY", landed_state: "ON_GROUND" },
    position: { lat, lon, alt_m: 0, heading_deg: 90, groundspeed_ms: 0, climb_ms: 0 },
    attitude: { roll_deg: 0, pitch_deg: 0, yaw_deg: 90 },
    battery: { pct: 100, volts: 12.6 },
    gps: { fix: "3D", sats: 10 },
    mission: { current: null },
    link: { connected: true, loss_percent: 0, heartbeat_age_s: 0.2, status: "ok", chaos: { drop_percent: 0, cut_left_s: 0 } },
  };
}
