import { describe, expect, it } from "vitest";
import { horizonTransform } from "./attitude.ts";

describe("horizonTransform", () => {
  it("level flight leaves the horizon alone", () => expect(horizonTransform(0, 0)).toBe("rotate(0) translate(0 0)"));
  it("roll right turns the horizon the other way", () =>
    expect(horizonTransform(30, 0)).toBe("rotate(-30) translate(0 0)"));
  it("nose up moves the horizon down, 3 px per degree", () =>
    expect(horizonTransform(0, 10)).toBe("rotate(0) translate(0 30)"));
  it("clamps pitch to 30 degrees", () => expect(horizonTransform(0, 50)).toBe("rotate(0) translate(0 90)"));
  it("unknown values draw level", () => expect(horizonTransform(null, null)).toBe("rotate(0) translate(0 0)"));
});
