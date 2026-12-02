import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSource, type ConnectionState } from "./source.ts";
import type { BridgeMessage } from "./protocol.ts";

/** Stands in for the browser's WebSocket: the test fires its events by hand. */
class FakeSocket {
  listeners: Record<string, ((e: any) => void)[]> = {};
  closed = false;
  constructor(public url: string) {}
  addEventListener(type: string, fn: (e: any) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  close() {
    this.closed = true;
  }
  fire(type: string, e: any = {}) {
    for (const fn of this.listeners[type] ?? []) fn(e);
  }
}

let sockets: FakeSocket[];
let states: [ConnectionState, number | undefined][];
let messages: BridgeMessage[];
let stop: () => void;

function startSource() {
  const source = new LiveSource("ws://test", {
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s as unknown as WebSocket;
    },
  });
  stop = source.start({
    onMessage: (m) => messages.push(m),
    onState: (s, retryInMs) => states.push([s, retryInMs]),
  });
}

const last = () => sockets[sockets.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  states = [];
  messages = [];
});
afterEach(() => {
  stop?.();
  vi.useRealTimers();
});

describe("LiveSource", () => {
  it("connects and reports states", () => {
    startSource();
    expect(states).toEqual([["connecting", undefined]]);
    last().fire("open");
    expect(states.at(-1)).toEqual(["open", undefined]);
  });

  it("parses messages", () => {
    startSource();
    last().fire("open");
    last().fire("message", { data: '{"type":"event","drone_id":1}' });
    expect(messages).toEqual([{ type: "event", drone_id: 1 }]);
  });

  it("ignores bad JSON", () => {
    startSource();
    last().fire("open");
    expect(() => last().fire("message", { data: "not json" })).not.toThrow();
    expect(messages).toEqual([]);
    expect(states.at(-1)).toEqual(["open", undefined]);
  });

  it("reconnects with backoff 1 s, 2 s, then 5 s", () => {
    startSource();
    const waits: (number | undefined)[] = [];
    for (let i = 0; i < 4; i++) {
      last().fire("close");
      waits.push(states.at(-1)![1]);
      const before = sockets.length;
      vi.advanceTimersByTime(waits[i]! - 1);
      expect(sockets.length).toBe(before); // not yet
      vi.advanceTimersByTime(1);
      expect(sockets.length).toBe(before + 1); // new try
    }
    expect(waits).toEqual([1000, 2000, 5000, 5000]);
    expect(states.filter(([s]) => s === "reconnecting").length).toBe(4);
  });

  it("goes back to 1 s after a successful open", () => {
    startSource();
    last().fire("close");
    vi.advanceTimersByTime(1000);
    last().fire("close");
    vi.advanceTimersByTime(2000);
    last().fire("open");
    last().fire("close");
    expect(states.at(-1)).toEqual(["reconnecting", 1000]);
  });

  it("stop ends everything", () => {
    startSource();
    const socket = last();
    stop();
    expect(socket.closed).toBe(true);
    socket.fire("close"); // the close our own stop() caused
    vi.advanceTimersByTime(10_000);
    expect(sockets.length).toBe(1);
  });
});
