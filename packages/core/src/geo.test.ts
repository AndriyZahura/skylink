import { describe, expect, it } from "vitest";
import { demoPatrol, hasFix, offsetMeters } from "./geo.ts";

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
