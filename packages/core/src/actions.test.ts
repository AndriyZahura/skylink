import { describe, expect, it } from "vitest";
import { allowedActions } from "./actions.ts";
import type { LandedState, Snapshot } from "./protocol.ts";

function snap(armed: boolean | null, landed_state: LandedState | null, alt_m = 0): Snapshot {
  return {
    type: "snapshot", seq: 0, ts: 0, drone_id: 1,
    status: { sysid: 1, vehicle_type: "QUADROTOR", mode: "STABILIZE", armed, system_status: "STANDBY", landed_state },
    position: { lat: 1, lon: 2, alt_m, heading_deg: 0, groundspeed_ms: 0, climb_ms: 0 },
    attitude: { roll_deg: 0, pitch_deg: 0, yaw_deg: 0 },
    battery: { pct: 100, volts: 12.6 },
    gps: { fix: "3D", sats: 10 },
    link: { connected: true, loss_percent: 0, heartbeat_age_s: 0.2, status: "ok" },
  };
}

const sorted = (s: Set<string>) => [...s].sort();

describe("allowedActions: the drone says where it is", () => {
  it("disarmed on the ground: only arm", () => {
    expect(sorted(allowedActions(snap(false, "ON_GROUND"), true))).toEqual(["arm"]);
  });

  it("armed on the ground: disarm or take off", () => {
    expect(sorted(allowedActions(snap(true, "ON_GROUND"), true))).toEqual(["disarm", "takeoff"]);
  });

  it("taking off, in the air, landing: hold, return home, land; never disarm", () => {
    for (const state of ["TAKEOFF", "IN_AIR", "LANDING"] as const) {
      expect(sorted(allowedActions(snap(true, state), true))).toEqual(["hold", "land", "rtl"]);
    }
  });

  it("altitude does not decide: 0.3 m but IN_AIR is flying", () => {
    expect(sorted(allowedActions(snap(true, "IN_AIR", 0.3), true))).toEqual(["hold", "land", "rtl"]);
  });

  it("landed state not known yet: nothing", () => {
    expect(allowedActions(snap(false, null), true).size).toBe(0);
    expect(allowedActions(snap(true, null), true).size).toBe(0);
  });

  it("unknown arming state: nothing", () => {
    expect(allowedActions(snap(null, "ON_GROUND"), true).size).toBe(0);
  });

  it("link not ok: nothing", () => {
    expect(allowedActions(snap(false, "ON_GROUND"), false).size).toBe(0);
    expect(allowedActions(snap(true, "IN_AIR"), false).size).toBe(0);
  });
});
