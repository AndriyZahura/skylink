// The bad-link switch for the bridge -> page layer (spec §8.3a, §8.5). It sits between a real
// source (live or replay) and the store, and throws some of one drone's messages away, so the
// page's own loss math and the real alert code see the gaps. On the public page (no bridge,
// no chaos) this is the only way to show a bad link.
import type { BridgeMessage, ScreenMessage } from "./protocol.ts";
import type { SourceHandlers, TelemetrySource } from "./source.ts";

/** One drone's switch. cutUntil is on the same clock as `clock` (page clock: performance.now). */
export type ScreenChaos = { dropPercent: number; cutUntil: number };

export class LossySource implements TelemetrySource {
  private readonly random: () => number;
  private readonly clock: () => number;

  /** `config` is read on every message, so the switch lives in one place (the store). */
  constructor(
    private readonly inner: TelemetrySource,
    private readonly config: (droneId: number) => ScreenChaos | undefined,
    opts: { random?: () => number; clock?: () => number } = {},
  ) {
    this.random = opts.random ?? Math.random;
    this.clock = opts.clock ?? (() => performance.now());
  }

  poll(): void {
    this.inner.poll?.();
  }

  start(h: SourceHandlers): () => void {
    return this.inner.start({
      onState: h.onState,
      onMessage: (m) => {
        if (!this.drop(m)) h.onMessage(m);
      },
    });
  }

  send(msg: ScreenMessage): boolean {
    return this.inner.send(msg);
  }

  private drop(m: BridgeMessage): boolean {
    // Only telemetry. Answers to our own commands are kept: losing them would only leave a
    // button "pending" until the 10 s silence rule, which tests nothing about the link.
    if (m.type !== "snapshot" && m.type !== "event") return false;
    const c = this.config(m.drone_id);
    if (!c) return false;
    if (this.clock() < c.cutUntil) return true;
    return c.dropPercent > 0 && this.random() * 100 < c.dropPercent;
  }
}
