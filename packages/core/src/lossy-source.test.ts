import { describe, expect, it } from "vitest";
import { LossySource, type ScreenChaos } from "./lossy-source.ts";
import type { BridgeMessage, ScreenMessage } from "./protocol.ts";
import type { SourceHandlers, TelemetrySource } from "./source.ts";

/** A source we push messages into by hand. */
class FakeSource implements TelemetrySource {
  h: SourceHandlers | null = null;
  sent: ScreenMessage[] = [];
  start(h: SourceHandlers) { this.h = h; return () => { this.h = null; }; }
  send(m: ScreenMessage) { this.sent.push(m); return true; }
}

const snapOf = (drone_id: number) => ({ type: "snapshot", drone_id }) as unknown as BridgeMessage;
const eventOf = (drone_id: number) => ({ type: "event", drone_id }) as unknown as BridgeMessage;
const result = { type: "command_result", drone_id: 1 } as unknown as BridgeMessage;

function setup(config: Record<number, ScreenChaos>, randoms: number[] = [], clock = { t: 0 }) {
  const inner = new FakeSource();
  const src = new LossySource(inner, (id) => config[id], { random: () => randoms.shift() ?? 0.99, clock: () => clock.t });
  const got: BridgeMessage[] = [];
  src.start({ onMessage: (m) => got.push(m), onState: () => {} });
  return { inner, got, clock };
}

describe("LossySource (the bad-link switch inside the page)", () => {
  it("passes everything when the switch is off", () => {
    const { inner, got } = setup({});
    inner.h!.onMessage(snapOf(1));
    inner.h!.onMessage(eventOf(2));
    expect(got).toHaveLength(2);
  });

  it("drops about this % of one drone's snapshots and events, by a random draw", () => {
    const { inner, got } = setup({ 1: { dropPercent: 30, cutUntil: 0 } }, [0.29, 0.3, 0.1]);
    inner.h!.onMessage(snapOf(1)); // 0.29 * 100 < 30: dropped
    inner.h!.onMessage(snapOf(1)); // 30: kept
    inner.h!.onMessage(eventOf(1)); // 10: dropped
    inner.h!.onMessage(snapOf(2)); // other drone: always kept
    expect(got).toEqual([snapOf(1), snapOf(2)]);
  });

  it("a cut drops everything for that drone until it ends", () => {
    const clock = { t: 1000 };
    const { inner, got } = setup({ 1: { dropPercent: 0, cutUntil: 5000 } }, [], clock);
    inner.h!.onMessage(snapOf(1));
    clock.t = 5000;
    inner.h!.onMessage(snapOf(1));
    expect(got).toHaveLength(1);
  });

  it("never drops answers to our own commands (they are not telemetry)", () => {
    const { inner, got } = setup({ 1: { dropPercent: 100, cutUntil: Infinity } });
    inner.h!.onMessage(result);
    expect(got).toEqual([result]);
  });

  it("sends go straight through", () => {
    const inner = new FakeSource();
    const src = new LossySource(inner, () => undefined);
    const m = { type: "command", request_id: "a", drone_id: 1, action: "arm" } as const;
    expect(src.send(m)).toBe(true);
    expect(inner.sent).toEqual([m]);
  });
});

describe("LossySource.poll (Lesson 12)", () => {
  it("passes poll on to the source inside it", () => {
    let polled = 0;
    const inner = { start: () => () => {}, send: () => true, poll: () => { polled++; } };
    new LossySource(inner, () => undefined).poll();
    expect(polled).toBe(1);
  });
});
