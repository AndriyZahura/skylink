import { describe, expect, it } from "vitest";
import type { BridgeMessage, Snapshot } from "./protocol.ts";
import { KEEPALIVE_MS, parseClip, ReplaySource, type Clip } from "./replay.ts";

const snapAt = (seq: number, alt: number) =>
  ({ type: "snapshot", seq, ts: 1000 + seq, drone_id: 3, status: { sysid: 3 }, position: { alt_m: alt } }) as unknown;

const CLIP_TEXT = [
  { skylink_recording: 1, name: "grid", drone_id: 3, duration_s: 2, points: 2, from_run: "r", started_ms: 1000 },
  { t: 0.2, msg: snapAt(7, 0) },
  { t: 0.5, msg: { type: "route", drone_id: 3, waypoints: [{ lat: 1, lon: 2, alt_m: 20 }] } },
  { t: 1.0, msg: { type: "event", ts: 2000, drone_id: 3, kind: "armed", severity: "info", text: "armed" } },
  { t: 1.2, msg: snapAt(8, 5) },
  { t: 2.0, msg: snapAt(9, 10) },
].map((l) => JSON.stringify(l)).join("\n") + "\n";

function setup() {
  const clock = { now: 0, wall: 50_000 };
  const clip = parseClip(CLIP_TEXT, 4); // played as drone 4
  const src = new ReplaySource([clip], { clock: () => clock.now, wall: () => clock.wall, timer: false });
  const got: BridgeMessage[] = [];
  const states: string[] = [];
  src.start({ onMessage: (m) => got.push(m), onState: (s) => states.push(s) });
  const snaps = () => got.filter((m): m is Snapshot => m.type === "snapshot");
  const step = (ms: number) => { clock.now += ms; clock.wall += ms; src.step(); };
  return { clip, src, got, states, snaps, step, clock };
}

describe("parseClip", () => {
  it("reads the header and the lines, and plays the clip as the given drone", () => {
    const clip: Clip = parseClip(CLIP_TEXT, 4);
    expect(clip).toMatchObject({ name: "grid", droneId: 4, durationS: 2 });
    expect(clip.lines.map((l) => l.t)).toEqual([0.2, 0.5, 1.0, 1.2, 2.0]);
  });

  it("skips a broken line instead of failing the whole clip", () => {
    const clip = parseClip(CLIP_TEXT + '{"t": 3, "msg": {"no_type": 1}}\nnot json\n', 4);
    expect(clip.lines).toHaveLength(5);
  });
});

describe("ReplaySource", () => {
  it("opens at once and shows the first frame (route + first snapshot) before Play", () => {
    const { states, got, snaps } = setup();
    expect(states).toEqual(["open"]);
    expect(got.map((m) => m.type)).toEqual(["route", "snapshot"]);
    expect(snaps()[0].position.alt_m).toBe(0);
  });

  it("every message is moved to its own drone number", () => {
    const { got, snaps } = setup();
    expect(got.every((m) => m.drone_id === 4)).toBe(true);
    expect(snaps()[0].status.sysid).toBe(4);
  });

  it("plays each line when its time comes", () => {
    const { src, got, step } = setup();
    got.length = 0;
    src.play(4);
    step(900);
    expect(got.map((m) => m.type)).toEqual(["route"]); // t 0.5 (0.2 was the first frame)
    step(400);
    expect(got.map((m) => m.type)).toEqual(["route", "event", "snapshot"]); // t 1.0, 1.2
  });

  it("pause stops the clock; play goes on from there", () => {
    const { src, got, step, snaps } = setup();
    src.play(4);
    step(1100);
    src.pause(4);
    step(10_000);
    expect(src.status(4)).toMatchObject({ playing: false, atS: 1.1 });
    src.play(4);
    step(150);
    expect(snaps().at(-1)!.position.alt_m).toBe(5); // t 1.2 now
    expect(got.filter((m) => m.type === "event")).toHaveLength(1);
  });

  it("while paused the last snapshot is sent again, so the page does not call it link lost", () => {
    const { src, snaps, step } = setup();
    const before = snaps().length;
    step(KEEPALIVE_MS);
    step(KEEPALIVE_MS);
    expect(snaps().length).toBe(before + 2);
    expect(snaps().at(-1)!.position.alt_m).toBe(0);
    expect(src.status(4)?.playing).toBe(false);
  });

  it("seq always goes up, also after Stop and a new Play (no 'bridge restart' on the page)", () => {
    const { src, snaps, step } = setup();
    src.play(4);
    step(2500);
    src.stop(4);
    src.play(4);
    step(2500);
    const seqs = snaps().map((s) => s.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it("times are moved to now: ts is the wall clock when the line is played", () => {
    const { src, got, step, clock } = setup();
    src.play(4);
    step(1000);
    const ev = got.find((m) => m.type === "event")!;
    expect(ev.type === "event" && ev.ts).toBe(clock.wall);
  });

  it("at the end it stops on the last frame; Play starts again from the start", () => {
    const { src, snaps, step } = setup();
    src.play(4);
    step(3000);
    expect(src.status(4)).toMatchObject({ playing: false, atS: 2, durationS: 2 });
    expect(snaps().at(-1)!.position.alt_m).toBe(10);
    src.play(4);
    expect(snaps().at(-1)!.position.alt_m).toBe(0); // back to the first frame
    expect(src.status(4)).toMatchObject({ playing: true, atS: 0 });
  });

  it("stop goes back to the first frame and waits", () => {
    const { src, snaps, step } = setup();
    src.play(4);
    step(1500);
    src.stop(4);
    expect(src.status(4)).toMatchObject({ playing: false, atS: 0 });
    expect(snaps().at(-1)!.position.alt_m).toBe(0);
  });

  it("cannot send anything: there is no drone behind a recording", () => {
    const { src } = setup();
    expect(src.send({ type: "command", request_id: "x", drone_id: 4, action: "rtl" })).toBe(false);
  });

  it("after stop() nothing more is delivered", () => {
    const clock = { now: 0 };
    const src = new ReplaySource([parseClip(CLIP_TEXT, 1)], { clock: () => clock.now, timer: false });
    const got: BridgeMessage[] = [];
    const stop = src.start({ onMessage: (m) => got.push(m), onState: () => {} });
    stop();
    src.play(1);
    clock.now = 5000;
    src.step();
    expect(got).toHaveLength(2); // only the first frame
  });
});

describe("review fixes (Lesson 12)", () => {
  it("poll() moves the replay on, so the page's own tick never sees an old snapshot", () => {
    const clock = { now: 0 };
    const src = new ReplaySource([parseClip(CLIP_TEXT, 1)], { clock: () => clock.now, timer: false });
    const got: BridgeMessage[] = [];
    src.start({ onMessage: (m) => got.push(m), onState: () => {} });
    src.play(1);
    clock.now = 1300;
    src.poll();
    expect(got.filter((m) => m.type === "snapshot")).toHaveLength(2); // first frame + t 1.2
  });

  it("pause right at the end never shows a time past the end", () => {
    const clock = { now: 0 };
    const src = new ReplaySource([parseClip(CLIP_TEXT, 1)], { clock: () => clock.now, timer: false });
    src.start({ onMessage: () => {}, onState: () => {} });
    src.play(1);
    clock.now = 2040; // past the 2 s end, before the next step noticed it
    src.pause(1);
    expect(src.status(1)?.atS).toBe(2);
  });
});
