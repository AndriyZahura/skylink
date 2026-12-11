// Lesson 12: plays recorded flights through the same TelemetrySource interface as the live
// bridge, so the rest of the page can't tell them apart (spec §8.4, §8.5).
//
// Each drone has its own clock (Play / Pause / Stop): drones can be at different points.
// The clock is the page's monotonic clock (performance.now), never the wall clock: the
// recorded `t` says how long to wait between lines, and only a clock that never jumps
// keeps those gaps right. The wall clock is used for one thing: stamping `ts`, so events
// show today's time instead of the day of the recording.
import { checkMessage } from "./check.ts";
import type { BridgeMessage, ScreenMessage, Snapshot } from "./protocol.ts";
import type { SourceHandlers, TelemetrySource } from "./source.ts";

/** While a drone is paused or stopped, its last snapshot is sent again this often:
 *  the bridge does the same for a drone on the ground, and without it the page would
 *  call the drone "link lost" after 3 s. */
export const KEEPALIVE_MS = 200;
const STEP_MS = 50;

export type ClipLine = { t: number; msg: BridgeMessage };
/** One recorded flight, played as drone `droneId` (its number on this page, not in the recording). */
export type Clip = { name: string; droneId: number; durationS: number; lines: ClipLine[] };
export type PlayStatus = { name: string; playing: boolean; atS: number; durationS: number };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null;

/** A clip file (header line, then {t, msg} lines). A broken line is skipped, not fatal. */
export function parseClip(text: string, droneId: number): Clip {
  let header: Record<string, unknown> | null = null;
  const lines: ClipLine[] = [];
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue;
    let x: unknown;
    try {
      x = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isObj(x)) continue;
    if (header === null && x.skylink_recording === 1) {
      header = x;
      continue;
    }
    const msg = checkMessage(x.msg);
    if (typeof x.t === "number" && Number.isFinite(x.t) && msg) lines.push({ t: x.t, msg });
  }
  if (header === null) throw new Error("not a skylink recording");
  const last = lines.at(-1)?.t ?? 0;
  const durationS = typeof header.duration_s === "number" ? header.duration_s : last;
  return { name: String(header.name ?? "recording"), droneId, durationS, lines };
}

type Slot = {
  clip: Clip;
  next: number; // index of the next line to play
  atS: number; // clip time when the clock last stopped (or started)
  playing: boolean;
  playStart: number; // page clock when Play was pressed
  seq: number; // our own snapshot counter: always goes up, also after Stop
  lastSnap: Snapshot | null; // as recorded; re-stamped each time it is sent
  lastSentAt: number;
};

export class ReplaySource implements TelemetrySource {
  private readonly slots = new Map<number, Slot>();
  private readonly clock: () => number;
  private readonly wall: () => number;
  private readonly useTimer: boolean;
  private h: SourceHandlers | null = null;

  constructor(clips: Clip[], opts: { clock?: () => number; wall?: () => number; timer?: boolean } = {}) {
    this.clock = opts.clock ?? (() => performance.now());
    this.wall = opts.wall ?? (() => Date.now());
    this.useTimer = opts.timer ?? true;
    for (const clip of clips) {
      this.slots.set(clip.droneId, {
        clip, next: 0, atS: 0, playing: false, playStart: 0, seq: 0, lastSnap: null, lastSentAt: 0,
      });
    }
  }

  start(h: SourceHandlers): () => void {
    this.h = h;
    h.onState("open"); // nothing to connect to: the recordings are already here
    for (const slot of this.slots.values()) this.firstFrame(slot);
    const timer = this.useTimer ? setInterval(() => this.step(), STEP_MS) : null;
    return () => {
      this.h = null;
      if (timer !== null) clearInterval(timer);
    };
  }

  /** A recording has no drone behind it: commands, uploads and chaos go nowhere. */
  send(_msg: ScreenMessage): boolean {
    return false;
  }

  play(droneId: number): void {
    const slot = this.slots.get(droneId);
    if (!slot || slot.playing) return;
    if (slot.atS >= slot.clip.durationS) this.firstFrame(slot); // at the end: from the start again
    slot.playing = true;
    slot.playStart = this.clock();
  }

  pause(droneId: number): void {
    const slot = this.slots.get(droneId);
    if (!slot || !slot.playing) return;
    slot.atS = Math.min(this.timeOf(slot), slot.clip.durationS);
    slot.playing = false;
  }

  stop(droneId: number): void {
    const slot = this.slots.get(droneId);
    if (slot) this.firstFrame(slot);
  }

  status(droneId: number): PlayStatus | null {
    const slot = this.slots.get(droneId);
    if (!slot) return null;
    const atS = slot.playing ? Math.min(this.timeOf(slot), slot.clip.durationS) : slot.atS;
    return { name: slot.clip.name, playing: slot.playing, atS, durationS: slot.clip.durationS };
  }

  /** The page calls this right before its own tick (see TelemetrySource.poll). */
  poll(): void {
    this.step();
  }

  /** Moves every clock on and delivers what is due. Runs every 50 ms (tests call it by hand). */
  step(): void {
    if (!this.h) return;
    const now = this.clock();
    for (const slot of this.slots.values()) {
      if (slot.playing) {
        const at = Math.min(this.timeOf(slot), slot.clip.durationS);
        const { lines } = slot.clip;
        while (slot.next < lines.length && lines[slot.next].t <= at) this.deliver(slot, lines[slot.next++].msg);
        if (at >= slot.clip.durationS) {
          slot.playing = false; // the end: stay on the last frame
          slot.atS = slot.clip.durationS;
        }
      } else if (slot.lastSnap && now - slot.lastSentAt >= KEEPALIVE_MS) {
        this.deliver(slot, slot.lastSnap);
      }
    }
  }

  private timeOf(slot: Slot): number {
    return slot.atS + (this.clock() - slot.playStart) / 1000;
  }

  /** Back to the start, stopped: the route (so the map can draw it) and the drone on the ground. */
  private firstFrame(slot: Slot): void {
    slot.playing = false;
    slot.atS = 0;
    const { lines } = slot.clip;
    const route = lines.find((l) => l.msg.type === "route");
    const first = lines.findIndex((l) => l.msg.type === "snapshot");
    slot.next = first + 1; // lines before the first snapshot are not played again
    if (route) this.deliver(slot, route.msg);
    if (first >= 0) this.deliver(slot, lines[first].msg);
  }

  /** Re-numbers the message for this page and stamps it with the time it is played. */
  private deliver(slot: Slot, msg: BridgeMessage): void {
    if (!this.h) return;
    const id = slot.clip.droneId;
    let out: BridgeMessage;
    switch (msg.type) {
      case "snapshot":
        slot.lastSnap = msg;
        slot.lastSentAt = this.clock();
        out = { ...msg, drone_id: id, seq: ++slot.seq, ts: this.wall(), status: { ...msg.status, sysid: id } };
        break;
      case "event":
        out = { ...msg, drone_id: id, ts: this.wall() };
        break;
      case "route":
        out = { ...msg, drone_id: id };
        break;
      default:
        return; // command results are never recorded; nothing else to replay
    }
    this.h.onMessage(out);
  }
}
