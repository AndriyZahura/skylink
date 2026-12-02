import { describe, expect, it, vi } from "vitest";
import { BLANK_STYLE, loadStyle } from "./mapstyle.ts";

describe("loadStyle", () => {
  it("returns the style JSON when the tile server answers", async () => {
    const style = { version: 8, sources: {}, layers: [] };
    const fetchFn = vi.fn(async () => new Response(JSON.stringify(style)));
    expect(await loadStyle(fetchFn, 3000)).toEqual(style);
  });

  it("falls back to the blank map when the server fails", async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError("offline"); });
    expect(await loadStyle(fetchFn, 3000)).toBe(BLANK_STYLE);
  });

  it("gives up after the timeout when the network hangs", async () => {
    vi.useFakeTimers();
    // Never answers, only rejects when aborted (like fetch on a dead route).
    const fetchFn = vi.fn((_url: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const result = loadStyle(fetchFn, 3000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await result).toBe(BLANK_STYLE);
    vi.useRealTimers();
  });
});
