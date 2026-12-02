import { describe, expect, it } from "vitest";
import { hasFix } from "./geo.ts";

describe("hasFix", () => {
  it("accepts a real position", () => expect(hasFix({ lat: -35.36, lon: 149.16 })).toBe(true));
  it("treats exactly 0/0 as no fix", () => expect(hasFix({ lat: 0, lon: 0 })).toBe(false));
  it("treats a missing coordinate as no fix", () => expect(hasFix({ lat: null, lon: 149 })).toBe(false));
  it("accepts a 0 on one axis (equator or prime meridian)", () =>
    expect(hasFix({ lat: 0, lon: 149.16 })).toBe(true));
});
