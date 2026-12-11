import { SeqTracker } from "@skylink/core";
import { describe, expect, it } from "vitest";
import { snap } from "./fixtures.ts";
import {
  editableDraft, initialFleet, latestCommand, linkStatus, MAX_EVENTS, reduce, SILENT_MS, type FleetState, type Input,
} from "./store.ts";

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

describe("commands", () => {
  const sent = (request_id: string, ok = true, drone_id = 2, at = 0): Input =>
    ({ kind: "sent", request_id, drone_id, action: "arm", ok, at });
  const result = (request_id: string, r: "accepted" | "refused", text = ""): Input => ({
    kind: "message", at: 0,
    msg: { type: "command_result", request_id, drone_id: 2, action: "arm", result: r, text },
  });

  it("a sent command is pending", () => {
    expect(run([sent("a")]).commands.a).toMatchObject({ drone_id: 2, action: "arm", status: "pending" });
  });

  it("a send that could not go out is 'no answer: not connected'", () => {
    expect(run([sent("a", false)]).commands.a).toMatchObject({ status: "no_answer", text: "not connected" });
  });

  it("a result sets status and text", () => {
    const s = run([sent("a"), result("a", "refused", "FAILED: Arm: Throttle too high")]);
    expect(s.commands.a).toMatchObject({ status: "refused", text: "FAILED: Arm: Throttle too high" });
  });

  it("a result for a request we never sent is ignored", () => {
    const s = run([sent("a"), result("zzz", "accepted")]);
    expect(Object.keys(s.commands)).toEqual(["a"]);
  });

  it("losing the bridge ends pending commands: their answer can never come", () => {
    const s = run([sent("a"), sent("b"), result("b", "accepted"),
      { kind: "state", state: "reconnecting", retryInMs: 1000 }]);
    expect(s.commands.a).toMatchObject({ status: "no_answer", text: "connection lost" });
    expect(s.commands.b.status).toBe("accepted");
  });

  it("keeps only the newest 20 commands", () => {
    const s = run(Array.from({ length: 25 }, (_, i) => sent(`r${i}`)));
    expect(Object.keys(s.commands).length).toBe(20);
    expect(s.commands.r0).toBeUndefined();
    expect(s.commands.r24).toBeDefined();
  });

  it("latestCommand is the newest one for that drone", () => {
    const s = run([sent("a", true, 2), sent("b", true, 3), sent("c", true, 2), sent("d", true, 3)]);
    expect(latestCommand(s.commands, 2)?.request_id).toBe("c");
    expect(latestCommand(s.commands, 9)).toBeUndefined();
  });

  it("a pending command with no answer for 10 s ends as 'bridge silent'", () => {
    const s1 = run([sent("a", true, 2, 1000), { kind: "tick", now: 10_900 }]);
    expect(s1.commands.a.status).toBe("pending");
    const s2 = run([sent("a", true, 2, 1000), { kind: "tick", now: 11_100 }]);
    expect(s2.commands.a).toMatchObject({ status: "no_answer", text: "bridge silent" });
  });
});

describe("routes (Lesson 7)", () => {
  const wps = [{ lat: -35.36, lon: 149.17, alt_m: 15 }, { lat: -35.361, lon: 149.171, alt_m: 15 }];
  const route = (waypoints: typeof wps | null, drone_id = 2): Input =>
    ({ kind: "message", at: 0, msg: { type: "route", drone_id, waypoints } });

  it("a route message sets that drone's route", () => {
    const s = run([route(wps), route(null, 3)]);
    expect(s.routes[2]).toEqual(wps);
    expect(s.routes[3]).toBeNull();
  });

  it("a new connection forgets routes: the bridge sends again the ones it knows", () => {
    // A restarted bridge knows no routes; keeping ours would enable Start for a route it forgot.
    const s = run([route(wps), { kind: "state", state: "reconnecting", retryInMs: 1000 }]);
    expect(s.routes[2]).toEqual(wps); // still shown while we wait
    expect(run([route(wps), { kind: "state", state: "open" }]).routes).toEqual({});
  });

  it("a failed upload's null replaces the old route: unknown now", () => {
    expect(run([route(wps), route(null)]).routes[2]).toBeNull();
  });

  it("an upload is tracked like a command", () => {
    const s = run([
      { kind: "sent", request_id: "u", drone_id: 2, action: "upload_route", ok: true, at: 0 },
      { kind: "message", at: 0, msg: { type: "command_result", request_id: "u", drone_id: 2,
        action: "upload_route", result: "accepted", text: "" } },
    ]);
    expect(s.commands.u).toMatchObject({ action: "upload_route", status: "accepted" });
  });
});

describe("route editor (Lesson 8)", () => {
  const wps = [{ lat: -35.36, lon: 149.17, alt_m: 15 }, { lat: -35.361, lon: 149.171, alt_m: 20 }];
  const one = [{ lat: -35.37, lon: 149.18, alt_m: 15 }];
  const route: Input = { kind: "message", at: 0, msg: { type: "route", drone_id: 2, waypoints: wps } };
  const upload = (request_id: string, ok = true, drone_id = 2): Input =>
    ({ kind: "sent", request_id, drone_id, action: "upload_route", ok, at: 0 });
  const answer = (request_id: string, result: "accepted" | "refused"): Input => ({
    kind: "message", at: 0,
    msg: { type: "command_result", request_id, drone_id: 2, action: "upload_route", result, text: "" },
  });

  it("starts from the drone's known route, or empty", () => {
    expect(run([route, { kind: "edit-start", droneId: 2 }]).editor).toEqual({ droneId: 2, points: wps, requestId: null });
    expect(run([{ kind: "edit-start", droneId: 3 }]).editor).toEqual({ droneId: 3, points: [], requestId: null });
  });

  it("a draft replaces the points; Cancel closes the editor and the route stays", () => {
    const s = run([route, { kind: "edit-start", droneId: 2 }, { kind: "draft", points: one }]);
    expect(s.editor!.points).toEqual(one);
    const c = reduce(s, { kind: "edit-cancel" }, new SeqTracker());
    expect(c.editor).toBeNull();
    expect(c.routes[2]).toEqual(wps); // the page's draft never was the drone's route
  });

  it("a draft with no editor open is ignored", () => {
    expect(run([{ kind: "draft", points: one }]).editor).toBeNull();
  });

  it("uploading freezes the draft until the drone answers", () => {
    const s = run([{ kind: "edit-start", droneId: 2 }, { kind: "draft", points: one }, upload("u"),
      { kind: "draft", points: wps }]);
    expect(s.editor).toEqual({ droneId: 2, points: one, requestId: "u" });
  });

  it("ACCEPTED closes the editor: the route message brings the drone's route", () => {
    const s = run([{ kind: "edit-start", droneId: 2 }, { kind: "draft", points: one }, upload("u"), answer("u", "accepted")]);
    expect(s.editor).toBeNull();
  });

  it("any other answer keeps the draft so the operator can fix it and try again", () => {
    const s = run([{ kind: "edit-start", droneId: 2 }, { kind: "draft", points: one }, upload("u"), answer("u", "refused")]);
    expect(s.editor).toEqual({ droneId: 2, points: one, requestId: null });
  });

  it("a send that could not go out does not freeze the draft", () => {
    expect(run([{ kind: "edit-start", droneId: 2 }, upload("u", false)]).editor!.requestId).toBeNull();
  });

  it("an upload for another drone does not touch the draft", () => {
    expect(run([{ kind: "edit-start", droneId: 2 }, upload("u", true, 3)]).editor!.requestId).toBeNull();
  });

  it("an old upload's answer does not close a newer editor", () => {
    const s = run([{ kind: "edit-start", droneId: 2 }, upload("old"), { kind: "edit-cancel" },
      { kind: "edit-start", droneId: 2 }, { kind: "draft", points: one }, answer("old", "accepted")]);
    expect(s.editor).toEqual({ droneId: 2, points: one, requestId: null });
  });

  it("losing the bridge or 10 s of silence unfreezes the draft: no answer will come", () => {
    const lost = run([{ kind: "edit-start", droneId: 2 }, upload("u"), { kind: "state", state: "reconnecting" }]);
    expect(lost.editor!.requestId).toBeNull();
    const silent = run([{ kind: "edit-start", droneId: 2 }, upload("u"), { kind: "tick", now: SILENT_MS + 1 }]);
    expect(silent.editor!.requestId).toBeNull();
  });
});

describe("editableDraft (review fix: the map edits only the selected drone's draft)", () => {
  const editing = (selectedId: number | null, requestId: string | null = null): FleetState =>
    ({ ...initialFleet, selectedId, editor: { droneId: 2, points: [], requestId } });

  it("is the draft when its drone is selected and no upload waits", () =>
    expect(editableDraft(editing(2))).toEqual({ droneId: 2, points: [], requestId: null }));
  it("is null while another drone is selected: clicks must not change a draft you can't see", () =>
    expect(editableDraft(editing(3))).toBeNull());
  it("is null while the upload waits for the drone", () => expect(editableDraft(editing(2, "u"))).toBeNull());
  it("is null with no editor open", () => expect(editableDraft(initialFleet)).toBeNull());
});

describe("events and alerts (Lesson 10)", () => {
  const event = (text: string, drone_id = 1): Input => ({
    kind: "message", at: 0, msg: { type: "event", ts: 5, drone_id, kind: "mode", severity: "info", text },
  });
  const tick = (now: number): Input => ({ kind: "tick", now, wall: 9 });
  const open: Input = { kind: "state", state: "open" }; // alerts run only while connected
  const lowBattery = (seq: number, at: number) => {
    const m = snap(1, seq);
    return msg({ ...m, battery: { pct: 20, volts: 11 } }, at);
  };

  it("bridge events go into the stream, newest first", () => {
    const s = run([event("a"), event("b")]);
    expect(s.events.map((e) => e.text)).toEqual(["b", "a"]);
    expect(new Set(s.events.map((e) => e.key)).size).toBe(2);
  });

  it("the stream keeps only the newest 200", () => {
    const s = run(Array.from({ length: 205 }, (_, i) => event(String(i))));
    expect(s.events).toHaveLength(MAX_EVENTS);
    expect(s.events[0].text).toBe("204");
  });

  it("a tick raises an alert once, and puts it in the stream", () => {
    const s = run([open, lowBattery(0, 0), tick(100), lowBattery(1, 200), tick(300)]);
    expect(s.alerts.map((a) => a.kind)).toEqual(["battery_low"]);
    expect(s.events.map((e) => e.text)).toEqual(["ALERT battery low: 20 %"]);
    expect(s.events[0].from).toBe("alert");
  });

  it("no snapshot for over 3 s raises link lost", () => {
    const s = run([open, msg(snap(1, 0), 0), tick(3001)]);
    expect(s.alerts.map((a) => a.kind)).toEqual(["link_lost"]);
  });

  it("missing snapshots on this page raise link degraded", () => {
    // seq 0, 1, then 5: 3 lost of 6 sent in the last 5 s = 50 %
    const s = run([open, msg(snap(1, 0), 0), msg(snap(1, 1), 200), msg(snap(1, 5), 400), tick(500)]);
    expect(s.alerts.map((a) => a.kind)).toEqual(["link_degraded"]);
  });

  it("ack marks the alert as seen", () => {
    const s = run([open, lowBattery(0, 0), tick(100)]);
    const after = reduce(s, { kind: "ack", id: s.alerts[0].id }, new SeqTracker());
    expect(after.alerts[0].acked).toBe(true);
  });

  it("the page's bad-link switch: set and turn off", () => {
    const on = run([{ kind: "screen-chaos", droneId: 2, dropPercent: 0, cutS: 10, at: 1000 }]);
    expect(on.screenChaos[2]).toEqual({ dropPercent: 0, cutUntil: 11_000 });
    const off = reduce(on, { kind: "screen-chaos", droneId: 2, dropPercent: 0, cutS: 0, at: 2000 }, new SeqTracker());
    expect(off.screenChaos[2]).toBeUndefined();
  });
});

describe("review fixes (Lesson 10)", () => {
  const tick = (now: number): Input => ({ kind: "tick", now, wall: 9 });

  it("the bad-link answer does not hide the newest command or upload", () => {
    const s = run([
      { kind: "sent", request_id: "u", drone_id: 1, action: "upload_route", ok: true, at: 0 },
      { kind: "sent", request_id: "c", drone_id: 1, action: "chaos", ok: true, at: 1 },
    ]);
    expect(latestCommand(s.commands, 1)?.request_id).toBe("u");
    expect(latestCommand(s.commands, 1, true)?.request_id).toBe("c");
  });

  it("no per-drone alerts while the bridge connection is down (the top bar says it once)", () => {
    const s = run([{ kind: "state", state: "open" }, msg(snap(1, 0), 0), { kind: "state", state: "reconnecting", retryInMs: 1000 }, tick(9000)]);
    expect(s.alerts).toEqual([]);
  });

  it("right after a reconnect, a tick before the first snapshot raises nothing", () => {
    const s = run([msg(snap(1, 0), 0), tick(1000), { kind: "state", state: "reconnecting", retryInMs: 1000 },
      tick(9000), { kind: "state", state: "open" }, tick(9100)]);
    expect(s.alerts).toEqual([]);
  });
});

describe("connectFleet (Lesson 12 review fix)", () => {
  it("polls the source right before every tick, so a throttled background tab sees fresh data", async () => {
    const { vi } = await import("vitest");
    const { connectFleet, useFleet } = await import("./store.ts");
    vi.useFakeTimers();
    const order: string[] = [];
    const unsub = useFleet.subscribe((s, prev) => { if (s.now !== prev.now) order.push("tick"); });
    const stop = connectFleet({ start: () => () => {}, send: () => false, poll: () => order.push("poll") });
    vi.advanceTimersByTime(1000);
    stop();
    unsub();
    vi.useRealTimers();
    expect(order.slice(0, 4)).toEqual(["poll", "tick", "poll", "tick"]);
  });
});
