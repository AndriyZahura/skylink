// Where telemetry comes from. The app only sees TelemetrySource, so a live bridge
// (LiveSource) and a recorded flight (ReplaySource, Lesson 11) look the same.
import { checkMessage } from "./check.ts";
import type { BridgeMessage, ScreenMessage } from "./protocol.ts";

export type ConnectionState = "connecting" | "open" | "reconnecting";

export interface SourceHandlers {
  onMessage(m: BridgeMessage): void;
  /** retryInMs is set only for "reconnecting". */
  onState(s: ConnectionState, retryInMs?: number): void;
}

export interface TelemetrySource {
  /** Starts delivering. Returns a function that stops it for good. */
  start(h: SourceHandlers): () => void;
  /** Sends a command or a route upload. False if it could not go out (not connected, or a replay). */
  send(msg: ScreenMessage): boolean;
  /** Optional (Lesson 12): called by the page right before each tick. A replay delivers what
   *  is due here, so a throttled background tab never sees every drone as minutes old. */
  poll?(): void;
}

const DEFAULT_BACKOFF_MS = [1000, 2000, 5000]; // same steps as the bridge uses for copters

export class LiveSource implements TelemetrySource {
  private readonly createSocket: (url: string) => WebSocket;
  private readonly backoffMs: number[];
  private openSocket: WebSocket | null = null; // set only while connected

  constructor(
    private readonly url: string,
    opts: { createSocket?: (url: string) => WebSocket; backoffMs?: number[] } = {},
  ) {
    this.createSocket = opts.createSocket ?? ((u) => new WebSocket(u));
    this.backoffMs = opts.backoffMs ?? DEFAULT_BACKOFF_MS;
  }

  start(h: SourceHandlers): () => void {
    let socket: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0; // tries in a row without a successful open
    let stopped = false;

    const connect = () => {
      h.onState("connecting");
      const ws = this.createSocket(this.url);
      socket = ws;
      // Every listener first asks: is this still our current socket, and are we running?
      // An old socket (before a reconnect) or a stopped source must not change anything.
      const stale = () => stopped || socket !== ws;
      ws.addEventListener("open", () => {
        if (stale()) return;
        failures = 0;
        this.openSocket = ws;
        h.onState("open");
      });
      ws.addEventListener("message", (e) => {
        if (stale()) return;
        let msg: unknown;
        try {
          msg = JSON.parse(e.data as string);
        } catch {
          return; // not JSON: skip it, keep the connection
        }
        const checked = checkMessage(msg); // skips anything without the fields we use
        if (checked) h.onMessage(checked);
      });
      // "close" also follows a failed connect, so one place handles both.
      ws.addEventListener("close", () => {
        if (this.openSocket === ws) this.openSocket = null;
        if (stale()) return;
        const wait = this.backoffMs[Math.min(failures, this.backoffMs.length - 1)];
        failures += 1;
        h.onState("reconnecting", wait);
        retryTimer = setTimeout(connect, wait);
      });
    };

    connect();
    return () => {
      stopped = true;
      this.openSocket = null;
      if (retryTimer !== null) clearTimeout(retryTimer);
      socket?.close();
    };
  }

  send(msg: ScreenMessage): boolean {
    if (this.openSocket === null) return false;
    this.openSocket.send(JSON.stringify(msg));
    return true;
  }
}
