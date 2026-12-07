import type { Feature, LineString, Point } from "geojson";
import { describe, expect, it } from "vitest";
import { snap } from "./fixtures.ts";
import { routeLinesGeoJSON, routePointsGeoJSON } from "./routelayers.ts";
import { initialFleet, type FleetState } from "./store.ts";

const wps = [
  { lat: -35.36, lon: 149.17, alt_m: 15 },
  { lat: -35.361, lon: 149.171, alt_m: 15 },
  { lat: -35.362, lon: 149.172, alt_m: 15 },
];

function state(current: number | null): FleetState {
  const s2 = snap(2, 0);
  s2.mission.current = current;
  return {
    ...initialFleet,
    drones: { 2: { snap: s2, trail: [], missed: 0, receivedAt: 0 }, 3: { snap: snap(3, 0), trail: [], missed: 0, receivedAt: 0 } },
    routes: { 2: wps, 3: null },
  };
}

describe("route layers", () => {
  it("one line per known route, in [lon, lat] order", () => {
    const lines = routeLinesGeoJSON(state(null)).features as Feature<LineString>[];
    expect(lines).toHaveLength(1);
    expect(lines[0].geometry.coordinates).toEqual(wps.map((w) => [w.lon, w.lat]));
    expect(lines[0].properties).toMatchObject({ drone_id: 2 });
  });

  it("numbered points from 1; only the one the drone flies to is current", () => {
    const pts = routePointsGeoJSON(state(1)).features as Feature<Point>[];
    expect(pts.map((f) => f.properties!.n)).toEqual([1, 2, 3]);
    expect(pts.map((f) => f.properties!.current)).toEqual([false, true, false]);
  });

  it("no current point while not on the route", () => {
    const pts = routePointsGeoJSON(state(null)).features;
    expect(pts.some((f) => f.properties!.current)).toBe(false);
  });

  it("a route for a drone we have no snapshot of still shows, with nothing current", () => {
    const s = { ...state(null), routes: { 9: wps } };
    expect(routePointsGeoJSON(s).features).toHaveLength(3);
  });
});
