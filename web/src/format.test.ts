import { describe, expect, it } from "vitest";
import { positionText } from "./format.ts";

describe("positionText", () => {
  it("shows lat, lon", () => expect(positionText({ lat: -35.363261, lon: 149.16523 })).toBe("-35.363261, 149.165230"));
  it("hides 0/0 before GPS lock", () => expect(positionText({ lat: 0, lon: 0 })).toBe("–"));
  it("hides a missing coordinate", () => expect(positionText({ lat: null, lon: 149 })).toBe("–"));
});
