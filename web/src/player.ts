// Lesson 12: loads the recorded flights for the public page and keeps the one player.
// Clip i in index.json plays as drone i + 1: two clips were flown by the same SITL drone,
// so the recording's own drone number can't be used on the page (spec §8.5, user 2026-12-11).
import { parseClip, ReplaySource } from "@skylink/core";

let player: ReplaySource | null = null;

/** The replay player, or null in live mode (or before the recordings have loaded). */
export const getPlayer = (): ReplaySource | null => player;

type IndexEntry = { file: string };

async function get(url: string, fetchFn: typeof fetch): Promise<Response> {
  const res = await fetchFn(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}

/** base = where the page is served from ("/" locally, "/skylink/" on GitHub Pages). */
export async function loadPlayer(base: string, fetchFn: typeof fetch = fetch): Promise<ReplaySource> {
  const index = (await (await get(`${base}recordings/index.json`, fetchFn)).json()) as { recordings: IndexEntry[] };
  const clips = await Promise.all(index.recordings.map(async (e, i) =>
    parseClip(await (await get(`${base}recordings/${e.file}`, fetchFn)).text(), i + 1)));
  player = new ReplaySource(clips);
  return player;
}
