import { describe, expect, it } from "vitest";
import { allowedActions, canUploadRoute } from "./actions.ts";
import type { LandedState, Snapshot } from "./protocol.ts";

function snap(armed: boolean | null, landed_state: LandedState | null, alt_m = 0, mode = "STABILIZE"): Snapshot {
  return {
    type: "snapshot", seq: 0, ts: 0, drone_id: 1,
    status: { sysid: 1, vehicle_type: "QUADROTOR", mode, armed, system_status: "STANDBY", landed_state },
    position: { lat: 1, lon: 2, alt_m, heading_deg: 0, groundspeed_ms: 0, climb_ms: 0 },
    attitude: { roll_deg: 0, pitch_deg: 0, yaw_deg: 0 },
    battery: { pct: 100, volts: 12.6 },
    gps: { fix: "3D", sats: 10 },
    mission: { current: null },
    link: { connected: true, loss_percent: 0, heartbeat_age_s: 0.2, status: "ok", chaos: { drop_percent: 0, cut_left_s: 0 } },
  };
}

const sorted = (s: Set<string>) => [...s].sort();

describe("allowedActions: the drone says where it is", () => {
  it("disarmed on the ground: only arm", () => {
    expect(sorted(allowedActions(snap(false, "ON_GROUND"), true, false))).toEqual(["arm"]);
  });

  it("armed on the ground: disarm or take off", () => {
    expect(sorted(allowedActions(snap(true, "ON_GROUND"), true, false))).toEqual(["disarm", "takeoff"]);
  });

  it("taking off, in the air, landing: hold, return home, land; never disarm", () => {
    for (const state of ["TAKEOFF", "IN_AIR", "LANDING"] as const) {
      expect(sorted(allowedActions(snap(true, state), true, false))).toEqual(["hold", "land", "rtl"]);
    }
  });

  it("altitude does not decide: 0.3 m but IN_AIR is flying", () => {
    expect(sorted(allowedActions(snap(true, "IN_AIR", 0.3), true, false))).toEqual(["hold", "land", "rtl"]);
  });

  it("landed state not known yet: nothing", () => {
    expect(allowedActions(snap(false, null), true, false).size).toBe(0);
    expect(allowedActions(snap(true, null), true, false).size).toBe(0);
  });

  it("unknown arming state: nothing", () => {
    expect(allowedActions(snap(null, "ON_GROUND"), true, false).size).toBe(0);
  });

  it("link not ok: nothing", () => {
    expect(allowedActions(snap(false, "ON_GROUND"), false, false).size).toBe(0);
    expect(allowedActions(snap(true, "IN_AIR"), false, false).size).toBe(0);
  });
});

describe("allowedActions with a route (Lesson 7)", () => {
  it("on the ground: start joins arm, or disarm and take off", () => {
    expect(sorted(allowedActions(snap(false, "ON_GROUND"), true, true))).toEqual(["arm", "start"]);
    expect(sorted(allowedActions(snap(true, "ON_GROUND"), true, true))).toEqual(["disarm", "start", "takeoff"]);
  });

  it("no route: never start or resume (user, 2026-12-07)", () => {
    expect(sorted(allowedActions(snap(false, "ON_GROUND"), true, false))).toEqual(["arm"]);
    expect(sorted(allowedActions(snap(true, "IN_AIR", 10, "GUIDED"), true, false))).toEqual(["hold", "land", "rtl"]);
  });

  it("holding in the air: resume", () => {
    expect(sorted(allowedActions(snap(true, "IN_AIR", 10, "GUIDED"), true, true))).toEqual(
      ["hold", "land", "resume", "rtl"]);
  });

  it("already flying the route (AUTO): no resume", () => {
    expect(sorted(allowedActions(snap(true, "IN_AIR", 10, "AUTO"), true, true))).toEqual(["hold", "land", "rtl"]);
  });
});

describe("canUploadRoute", () => {
  it("on the ground, or holding in the air (Hold = GUIDED)", () => {
    expect(canUploadRoute(snap(false, "ON_GROUND"), true)).toBe(true);
    expect(canUploadRoute(snap(true, "IN_AIR", 10, "GUIDED"), true)).toBe(true);
  });

  it("not while flying in AUTO, in any other air mode, or during the take off", () => {
    expect(canUploadRoute(snap(true, "IN_AIR", 10, "AUTO"), true)).toBe(false);
    expect(canUploadRoute(snap(true, "IN_AIR", 10, "RTL"), true)).toBe(false);
    expect(canUploadRoute(snap(true, "IN_AIR", 10, "LOITER"), true)).toBe(false);
    expect(canUploadRoute(snap(true, "TAKEOFF", 3, "GUIDED"), true)).toBe(false);
  });

  it("not without a fix, a link, or a landed state", () => {
    const noFix = snap(false, "ON_GROUND");
    noFix.position.lat = null;
    expect(canUploadRoute(noFix, true)).toBe(false);
    expect(canUploadRoute(snap(false, "ON_GROUND"), false)).toBe(false);
    expect(canUploadRoute(snap(false, null), true)).toBe(false);
  });
});

describe("canUploadRoute: review fix", () => {
  it("not while taking off in AUTO (still ON_GROUND for about a second)", () => {
    expect(canUploadRoute(snap(true, "ON_GROUND", 0, "AUTO"), true)).toBe(false);
  });

  it("on the ground in AUTO but disarmed (a route that ended with a landing): yes", () => {
    expect(canUploadRoute(snap(false, "ON_GROUND", 0, "AUTO"), true)).toBe(true);
  });
});
