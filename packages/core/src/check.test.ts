import { describe, expect, it } from "vitest";
import { checkMessage } from "./check.ts";

const route = { type: "route", drone_id: 2, waypoints: [{ lat: -35.36, lon: 149.16, alt_m: 15 }] };
const result = { type: "command_result", request_id: "r1", drone_id: 2, action: "arm", result: "accepted", text: "" };

describe("checkMessage", () => {
  it("passes good routes, unknown routes and command results", () => {
    expect(checkMessage(route)).toBe(route);
    expect(checkMessage({ ...route, waypoints: null })).not.toBeNull();
    expect(checkMessage(result)).toBe(result);
    expect(checkMessage({ ...result, drone_id: null, action: "" })).not.toBeNull(); // a bad_request
  });

  it("drops a route with a bad point or a bad drone id", () => {
    expect(checkMessage({ ...route, waypoints: [{ lat: "-35", lon: 149, alt_m: 15 }] })).toBeNull();
    expect(checkMessage({ ...route, waypoints: [{ lat: -35, lon: 149 }] })).toBeNull();
    expect(checkMessage({ ...route, waypoints: "here" })).toBeNull();
    expect(checkMessage({ ...route, drone_id: "2" })).toBeNull();
  });

  it("drops a command result with an unknown result or a missing field", () => {
    expect(checkMessage({ ...result, result: "maybe" })).toBeNull();
    const { text: _, ...noText } = result;
    expect(checkMessage(noText)).toBeNull();
    expect(checkMessage({ ...result, request_id: 5 })).toBeNull();
  });

  it("passes snapshots and events as before (shape-checked in later lessons)", () => {
    const snap = { type: "snapshot", drone_id: 1 };
    expect(checkMessage(snap)).toBe(snap);
    expect(checkMessage({ type: "event", text: "x" })).not.toBeNull();
  });

  it("drops anything that is not an object with a string type", () => {
    for (const x of [[], null, 42, "text", { type: 5 }, {}]) expect(checkMessage(x)).toBeNull();
  });
});
