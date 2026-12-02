// Where telemetry comes from. The app only sees TelemetrySource, so a live bridge
// (LiveSource) and a recorded flight (ReplaySource, Lesson 11) look the same.
import type { BridgeMessage } from "./protocol.ts";

export type ConnectionState = "connecting" | "open" | "reconnecting";

export interface SourceHandlers {
  onMessage(m: BridgeMessage): void;
  /** retryInMs is set only for "reconnecting". */
  onState(s: ConnectionState, retryInMs?: number): void;
}

export interface TelemetrySource {
  /** Starts delivering. Returns a function that stops it for good. */
  start(h: SourceHandlers): () => void;
}

const DEFAULT_BACKOFF_MS = [1000, 2000, 5000]; // same steps as the bridge uses for copters

export class LiveSource implements TelemetrySource {
  private readonly createSocket: (url: string) => WebSocket;
  private readonly backoffMs: number[];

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
      ws.addEventListener("open", () => {
        failures = 0;
        h.onState("open");
      });
      ws.addEventListener("message", (e) => {
        let msg: BridgeMessage;
        try {
          msg = JSON.parse(e.data as string) as BridgeMessage;
        } catch {
          return; // not JSON: skip it, keep the connection
        }
        h.onMessage(msg);
      });
      // "close" also follows a failed connect, so one place handles both.
      ws.addEventListener("close", () => {
        if (stopped || socket !== ws) return;
        const wait = this.backoffMs[Math.min(failures, this.backoffMs.length - 1)];
        failures += 1;
        h.onState("reconnecting", wait);
        retryTimer = setTimeout(connect, wait);
      });
    };

    connect();
    return () => {
      stopped = true;
      if (retryTimer !== null) clearTimeout(retryTimer);
      socket?.close();
    };
  }
}
