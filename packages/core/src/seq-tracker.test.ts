import { describe, expect, it } from "vitest";
import { SeqTracker } from "./seq-tracker.ts";

describe("SeqTracker", () => {
  it("counts forward gaps per drone", () => {
    const t = new SeqTracker();
    expect(t.see(1, 7)).toBe(0); // first one: just the starting point
    expect(t.see(1, 8)).toBe(0);
    expect(t.see(1, 11)).toBe(2); // 9 and 10 missing
    expect(t.missed(1)).toBe(2);
  });

  it("treats a backwards seq as a bridge restart, not a loss", () => {
    const t = new SeqTracker();
    t.see(1, 11);
    expect(t.see(1, 3)).toBe(0);
    expect(t.see(1, 4)).toBe(0);
    expect(t.missed(1)).toBe(0);
  });

  it("keeps drones apart", () => {
    const t = new SeqTracker();
    t.see(1, 0);
    t.see(2, 50);
    expect(t.see(1, 1)).toBe(0);
    expect(t.see(2, 52)).toBe(1);
    expect(t.missed(1)).toBe(0);
    expect(t.missed(2)).toBe(1);
  });

  it("starts fresh after reset (new connection)", () => {
    const t = new SeqTracker();
    t.see(1, 10);
    t.reset();
    expect(t.see(1, 90)).toBe(0);
  });
});
