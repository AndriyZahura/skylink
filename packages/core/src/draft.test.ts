import { describe, expect, it } from "vitest";
import {
  addPoint, DEFAULT_ALT_M, draftProblem, MAX_WAYPOINTS, movePoint, removePoint, setAltitude,
} from "./draft.ts";
import type { Waypoint } from "./protocol.ts";

const A: Waypoint = { lat: -35.36, lon: 149.16, alt_m: 15 };
const B: Waypoint = { lat: -35.361, lon: 149.161, alt_m: 30 };

describe("addPoint", () => {
  it("adds at the end, lat first, at the default height", () =>
    expect(addPoint([], -35.1, 149.2)).toEqual([{ lat: -35.1, lon: 149.2, alt_m: DEFAULT_ALT_M }]));
  it("a new point takes the height of the last one", () =>
    expect(addPoint([A, B], -35.2, 149.3)[2].alt_m).toBe(30));
  it("never changes the array it was given", () => {
    const pts = [A];
    addPoint(pts, 1, 2);
    expect(pts).toEqual([A]);
  });
  it(`stops at ${MAX_WAYPOINTS} points (the bridge refuses more)`, () => {
    const full = Array.from({ length: MAX_WAYPOINTS }, () => A);
    expect(addPoint(full, 1, 2)).toBe(full);
  });
});

describe("movePoint / removePoint / setAltitude", () => {
  it("moves one point and keeps its height", () =>
    expect(movePoint([A, B], 1, -35.5, 149.5)).toEqual([A, { lat: -35.5, lon: 149.5, alt_m: 30 }]));
  it("removes one point", () => expect(removePoint([A, B], 0)).toEqual([B]));
  it("sets one point's height", () => expect(setAltitude([A, B], 0, 40)).toEqual([{ ...A, alt_m: 40 }, B]));
  it("a bad index changes nothing", () => {
    const pts = [A];
    expect(movePoint(pts, 3, 0, 0)).toBe(pts);
    expect(removePoint(pts, -1)).toBe(pts);
    expect(setAltitude(pts, 1, 20)).toBe(pts);
  });
});

describe("draftProblem", () => {
  it("is null for a good route", () => expect(draftProblem([A, B])).toBeNull());
  it("needs at least one point", () => expect(draftProblem([])).toBe("Add at least one point: click the map."));
  it("names the point with a bad height, counting from 1", () => {
    expect(draftProblem([A, { ...B, alt_m: 121 }])).toBe("Point 2: height must be 2-120 m.");
    expect(draftProblem([{ ...A, alt_m: 1.9 }])).toBe("Point 1: height must be 2-120 m.");
  });
  it("an empty or non-number height box (NaN) is a problem too", () =>
    expect(draftProblem([{ ...A, alt_m: NaN }])).toBe("Point 1: height must be 2-120 m."));
});
