import { describe, expect, it } from "vitest";
import { loadPlayer } from "./player.ts";

const clip = (name: string, drone: number) =>
  [
    { skylink_recording: 1, name, drone_id: drone, duration_s: 1 },
    { t: 0.1, msg: { type: "snapshot", seq: 1, ts: 1, drone_id: drone, status: { sysid: drone } } },
  ].map((l) => JSON.stringify(l)).join("\n");

function fakeFetch(files: Record<string, string>): typeof fetch {
  return (async (url: string) =>
    url in files
      ? new Response(files[url], { status: 200 })
      : new Response("nope", { status: 404 })) as unknown as typeof fetch;
}

describe("loadPlayer (public page)", () => {
  it("loads every clip in index.json from the page's base path, as drones 1, 2, 3…", async () => {
    const base = "/skylink/";
    const player = await loadPlayer(base, fakeFetch({
      "/skylink/recordings/index.json": JSON.stringify({ recordings: [{ file: "a.jsonl" }, { file: "b.jsonl" }] }),
      "/skylink/recordings/a.jsonl": clip("a", 3),
      "/skylink/recordings/b.jsonl": clip("b", 3), // same SITL drone: must not share a number here
    }));
    expect(player.status(1)?.name).toBe("a");
    expect(player.status(2)?.name).toBe("b");
  });

  it("a missing file fails loudly instead of showing an empty map", async () => {
    await expect(loadPlayer("/", fakeFetch({
      "/recordings/index.json": JSON.stringify({ recordings: [{ file: "gone.jsonl" }] }),
    }))).rejects.toThrow("HTTP 404");
  });
});
