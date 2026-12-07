import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSource, type ConnectionState } from "./source.ts";
import type { CommandMsg } from "./protocol.ts";
import type { BridgeMessage } from "./protocol.ts";

/** Stands in for the browser's WebSocket: the test fires its events by hand. */
class FakeSocket {
  listeners: Record<string, ((e: any) => void)[]> = {};
  closed = false;
  sent: string[] = [];
  constructor(public url: string) {}
  send(text: string) {
    this.sent.push(text);
  }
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
let source: LiveSource;

function startSource() {
  source = new LiveSource("ws://test", {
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

  it("skips messages that are not objects with a string type", () => {
    startSource();
    last().fire("open");
    for (const data of ["null", "42", '"text"', "[1]", '{"no":"type"}', '{"type":7}']) {
      last().fire("message", { data });
    }
    expect(messages).toEqual([]);
  });

  it("skips a command_result that fails its shape check (L6 minor)", () => {
    startSource();
    last().fire("open");
    last().fire("message", { data: '{"type":"command_result","request_id":"r1","result":"maybe"}' });
    expect(messages).toEqual([]);
  });

  it("ignores an old socket after a reconnect", () => {
    startSource();
    const old = last();
    old.fire("open");
    old.fire("close");
    vi.advanceTimersByTime(1000);
    last().fire("open");
    const before = states.length;
    old.fire("message", { data: '{"type":"event","drone_id":1}' });
    old.fire("open");
    expect(messages).toEqual([]);
    expect(states.length).toBe(before);
  });

  it("ignores messages after stop", () => {
    startSource();
    const socket = last();
    socket.fire("open");
    stop();
    socket.fire("message", { data: '{"type":"event","drone_id":1}' });
    expect(messages).toEqual([]);
  });
});

describe("LiveSource.send", () => {
  const cmd: CommandMsg = { type: "command", request_id: "r1", drone_id: 2, action: "arm" };

  it("returns false before the socket is open", () => {
    startSource();
    expect(source.send(cmd)).toBe(false);
    expect(last().sent).toEqual([]);
  });

  it("sends JSON once open", () => {
    startSource();
    last().fire("open");
    expect(source.send(cmd)).toBe(true);
    expect(JSON.parse(last().sent[0])).toEqual(cmd);
  });

  it("returns false after the socket closes, and after stop", () => {
    startSource();
    last().fire("open");
    last().fire("close");
    expect(source.send(cmd)).toBe(false);
    vi.advanceTimersByTime(1000);
    last().fire("open");
    stop();
    expect(source.send(cmd)).toBe(false);
  });
});
