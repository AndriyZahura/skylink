import { describe, expect, it } from "vitest";
import { demoPatrol, distanceMeters, farthestMeters, hasFix, moveRouteTo, offsetMeters } from "./geo.ts";

describe("hasFix", () => {
  it("accepts a real position", () => expect(hasFix({ lat: -35.36, lon: 149.16 })).toBe(true));
  it("treats exactly 0/0 as no fix", () => expect(hasFix({ lat: 0, lon: 0 })).toBe(false));
  it("treats a missing coordinate as no fix", () => expect(hasFix({ lat: null, lon: 149 })).toBe(false));
  it("accepts a 0 on one axis (equator or prime meridian)", () =>
    expect(hasFix({ lat: 0, lon: 149.16 })).toBe(true));
});

describe("offsetMeters", () => {
  it("111.32 m north is about 0.001 degrees of latitude", () => {
    const p = offsetMeters(-35, 149, 111.32, 0);
    expect(p.lat).toBeCloseTo(-34.999, 6);
    expect(p.lon).toBeCloseTo(149, 9);
  });

  it("east shrinks with latitude: at 60 degrees, a degree of longitude is half as long", () => {
    const p = offsetMeters(60, 10, 0, 55.66);
    expect(p.lon).toBeCloseTo(10.001, 5);
  });
});

describe("demoPatrol", () => {
  it("4 points, all at 15 m, all east of the drone (homes are 44 m apart north-south)", () => {
    const route = demoPatrol(-35.363261, 149.16523);
    expect(route).toHaveLength(4);
    for (const wp of route) {
      expect(wp.alt_m).toBe(15);
      expect(wp.lon).toBeGreaterThan(149.16523);
      expect(Math.abs(wp.lat - -35.363261)).toBeLessThan(0.0002); // within about 22 m north-south
    }
  });
});

describe("distanceMeters", () => {
  it("is 0 for the same point", () => expect(distanceMeters({ lat: -35.36, lon: 149.16 }, { lat: -35.36, lon: 149.16 })).toBe(0));
  it("one degree of latitude is about 111 km", () =>
    expect(distanceMeters({ lat: 0, lon: 0 }, { lat: 1, lon: 0 })).toBeCloseTo(111_195, -2));
  it("Canberra to Kyiv is about 14,800 km (works far away too)", () => {
    const d = distanceMeters({ lat: -35.28, lon: 149.13 }, { lat: 50.45, lon: 30.52 });
    expect(d / 1000).toBeGreaterThan(14_500);
    expect(d / 1000).toBeLessThan(15_100);
  });
});

describe("moveRouteTo", () => {
  const far = [
    { lat: 50.45, lon: 30.52, alt_m: 20 },
    { ...offsetMeters(50.45, 30.52, 100, 0), alt_m: 30 },
    { ...offsetMeters(50.45, 30.52, 100, 200), alt_m: NaN },
  ];
  const moved = moveRouteTo(far, -35.36, 149.16);
  it("puts point 1 on the given position", () => {
    expect(moved[0].lat).toBeCloseTo(-35.36, 9);
    expect(moved[0].lon).toBeCloseTo(149.16, 9);
  });
  it("keeps the shape in metres", () => {
    expect(distanceMeters(moved[0], moved[1])).toBeCloseTo(100, 0);
    expect(distanceMeters(moved[1], moved[2])).toBeCloseTo(200, 0);
    expect(moved[1].lat).toBeGreaterThan(moved[0].lat); // still north
    expect(moved[2].lon).toBeGreaterThan(moved[1].lon); // still east
  });
  it("keeps heights, even empty ones", () => {
    expect(moved.map((p) => p.alt_m)).toEqual([20, 30, NaN]);
  });
  it("an empty route stays empty", () => expect(moveRouteTo([], 1, 2)).toEqual([]));
});

describe("farthestMeters", () => {
  const here = { lat: -35.36, lon: 149.16 };
  it("is the largest distance of any point, not just point 1", () => {
    const pts = [{ lat: -35.36, lon: 149.16, alt_m: 20 }, { lat: -35.37, lon: 149.16, alt_m: 20 }, { lat: 30.52, lon: 50.45, alt_m: 20 }];
    expect(farthestMeters(pts, here)).toBe(distanceMeters(here, pts[2]));
  });
  it("is 0 for an empty route", () => expect(farthestMeters([], here)).toBe(0));
});
