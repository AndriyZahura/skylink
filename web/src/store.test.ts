import { SeqTracker } from "@skylink/core";
import { describe, expect, it } from "vitest";
import { snap } from "./fixtures.ts";
import { initialFleet, linkStatus, reduce, type FleetState, type Input } from "./store.ts";

function run(inputs: Input[]): FleetState {
  const seq = new SeqTracker();
  return inputs.reduce((s, input) => reduce(s, input, seq), initialFleet);
}
const msg = (m: ReturnType<typeof snap>, at = 0): Input => ({ kind: "message", msg: m, at });

describe("reduce", () => {
  it("stores the latest snapshot per drone", () => {
    const s = run([msg(snap(1, 0)), msg(snap(2, 0)), msg(snap(1, 1, -35.4))]);
    expect(Object.keys(s.drones)).toEqual(["1", "2"]);
    expect(s.drones[1].snap.seq).toBe(1);
    expect(s.drones[1].snap.position.lat).toBe(-35.4);
  });

  it("keeps only valid positions in the trail", () => {
    const s = run([msg(snap(1, 0, -35.36, 149.16)), msg(snap(1, 1, 0, 0)), msg(snap(1, 2, null, null))]);
    expect(s.drones[1].trail).toEqual([[149.16, -35.36]]);
  });

  it("caps the trail at 50 points, newest last", () => {
    const inputs = Array.from({ length: 60 }, (_, i) => msg(snap(1, i, -35 - i / 1000, 149)));
    const trail = run(inputs).drones[1].trail;
    expect(trail.length).toBe(50);
    expect(trail[49]).toEqual([149, -35 - 59 / 1000]);
  });

  it("counts stream gaps", () => {
    expect(run([msg(snap(1, 0)), msg(snap(1, 1)), msg(snap(1, 4))]).drones[1].missed).toBe(2);
  });

  it("stores the connection state", () => {
    const s = run([{ kind: "state", state: "reconnecting", retryInMs: 2000 }]);
    expect(s.connection).toBe("reconnecting");
    expect(s.retryInMs).toBe(2000);
  });

  it("selects and clears the selection", () => {
    expect(run([{ kind: "select", droneId: 2 }]).selectedId).toBe(2);
    expect(run([{ kind: "select", droneId: 2 }, { kind: "select", droneId: null }]).selectedId).toBeNull();
  });
});

describe("linkStatus", () => {
  const view = (connected: boolean, receivedAt = 1000) => {
    const s = snap(1, 0);
    return { snap: { ...s, link: { ...s.link, connected } }, receivedAt };
  };
  it("is ok when the page and the drone are both connected", () =>
    expect(linkStatus("open", view(true), 1500)).toBe("ok"));
  it("is lost when the bridge says the drone is gone", () =>
    expect(linkStatus("open", view(false), 1500)).toBe("lost"));
  it("is unknown while the page has no bridge: no news is not good news", () => {
    expect(linkStatus("reconnecting", view(true), 1500)).toBe("unknown");
    expect(linkStatus("connecting", view(false), 1500)).toBe("unknown");
  });
  it("is unknown when this drone's snapshots stopped for over 3 s, even while connected", () => {
    expect(linkStatus("open", view(true, 1000), 4000)).toBe("ok");
    expect(linkStatus("open", view(true, 1000), 4001)).toBe("unknown");
  });
});

describe("page clock", () => {
  it("records when each snapshot arrived", () => {
    const s = run([msg(snap(1, 0), 1200)]);
    expect(s.drones[1].receivedAt).toBe(1200);
  });
  it("tick moves the page clock", () => {
    expect(run([{ kind: "tick", now: 5000 }]).now).toBe(5000);
  });
});
