import { describe, expect, it } from "vitest";
import {
  ackAlert, alertConditions, MAX_ALERTS, REARM_MS, stepAlerts, streamLossPercent, type Alert, type DroneHealth,
} from "./alerts.ts";

const healthy: DroneHealth = {
  drone_id: 1, snapshotAgeMs: 200, connected: true, heartbeatAgeS: 0.5, bridgeLoss: 0, streamLoss: 0,
  batteryPct: 80, gpsFix: "3D", hadFix: true,
};
const kinds = (h: Partial<DroneHealth>) => alertConditions({ ...healthy, ...h }).map((c) => c.kind);

describe("alertConditions", () => {
  it("a healthy drone has none", () => {
    expect(kinds({})).toEqual([]);
  });

  it("link lost: no snapshot, no heartbeat, or the bridge says not connected", () => {
    expect(kinds({ snapshotAgeMs: 3001 })).toEqual(["link_lost"]);
    expect(kinds({ snapshotAgeMs: 3000 })).toEqual([]);
    expect(kinds({ heartbeatAgeS: 3.1 })).toEqual(["link_lost"]);
    expect(kinds({ heartbeatAgeS: null })).toEqual([]); // no heartbeat yet: not a loss
    expect(kinds({ connected: false })).toEqual(["link_lost"]);
  });

  it("link lost names the layer that failed", () => {
    const [c] = alertConditions({ ...healthy, heartbeatAgeS: 4.2 });
    expect(c.text).toBe("link lost: no heartbeat for 4 s");
    const [d] = alertConditions({ ...healthy, snapshotAgeMs: 5000 });
    expect(d.text).toBe("link lost: no data on this page for 5 s");
  });

  it("degraded: over 10 % lost on EITHER layer (the worse one)", () => {
    expect(kinds({ bridgeLoss: 10.5 })).toEqual(["link_degraded"]);
    expect(kinds({ streamLoss: 12 })).toEqual(["link_degraded"]);
    expect(kinds({ bridgeLoss: 10, streamLoss: 10 })).toEqual([]);
    expect(kinds({ bridgeLoss: null, streamLoss: null })).toEqual([]);
  });

  it("degraded is not raised on top of link lost", () => {
    expect(kinds({ connected: false, streamLoss: 50 })).toEqual(["link_lost"]);
  });

  it("battery: low under 30 %, critical under 15 % (critical replaces low)", () => {
    expect(kinds({ batteryPct: 30 })).toEqual([]);
    expect(kinds({ batteryPct: 29.9 })).toEqual(["battery_low"]);
    expect(kinds({ batteryPct: 15 })).toEqual(["battery_low"]);
    expect(kinds({ batteryPct: 14 })).toEqual(["battery_critical"]);
    expect(kinds({ batteryPct: null })).toEqual([]);
  });

  it("GPS lost: below a 3D fix, only after the drone had one", () => {
    expect(kinds({ gpsFix: "nofix" })).toEqual(["gps_lost"]);
    expect(kinds({ gpsFix: "2D" })).toEqual(["gps_lost"]);
    expect(kinds({ gpsFix: "RTK" })).toEqual([]);
    expect(kinds({ gpsFix: "nofix", hadFix: false })).toEqual([]); // still starting up
    expect(kinds({ gpsFix: null })).toEqual([]); // unknown is not "lost"
  });

  it("severity: link lost and battery critical are critical, the rest warnings", () => {
    const sev = (h: Partial<DroneHealth>) => alertConditions({ ...healthy, ...h })[0].severity;
    expect(sev({ connected: false })).toBe("critical");
    expect(sev({ batteryPct: 10 })).toBe("critical");
    expect(sev({ batteryPct: 20 })).toBe("warning");
    expect(sev({ streamLoss: 20 })).toBe("warning");
    expect(sev({ gpsFix: "nofix" })).toBe("warning");
  });
});

const low = { drone_id: 1, kind: "battery_low" as const, severity: "warning" as const, text: "battery low: 28 %" };

describe("stepAlerts", () => {
  it("raises once when a condition starts, not again while it lasts", () => {
    const a = stepAlerts([], [low], 1000);
    expect(a.raised.map((x) => x.kind)).toEqual(["battery_low"]);
    const b = stepAlerts(a.alerts, [low], 1500);
    expect(b.raised).toEqual([]);
    expect(b.alerts).toHaveLength(1);
  });

  it("a condition that comes back within 5 s is the same alert (no spam)", () => {
    let s = stepAlerts([], [low], 0).alerts;
    s = stepAlerts(s, [], 1000).alerts; // clear for a moment
    const back = stepAlerts(s, [low], 1000 + REARM_MS - 1);
    expect(back.raised).toEqual([]);
    expect(back.alerts).toHaveLength(1);
    expect(back.alerts[0].clearSince).toBeNull();
  });

  it("clear for 5 s ends the alert; the next time is a new alert", () => {
    let s = stepAlerts([], [low], 0).alerts;
    s = stepAlerts(s, [], 1000).alerts;
    const done = stepAlerts(s, [], 1000 + REARM_MS);
    expect(done.cleared.map((x) => x.kind)).toEqual(["battery_low"]);
    expect(done.alerts[0].cleared).toBe(true); // stays in the list until acknowledged
    const again = stepAlerts(done.alerts, [low], 7000);
    expect(again.raised).toHaveLength(1);
    expect(again.alerts).toHaveLength(2);
  });

  it("each drone and kind is separate", () => {
    const r = stepAlerts([], [low, { ...low, drone_id: 2 }, { ...low, kind: "gps_lost", text: "GPS fix lost" }], 0);
    expect(r.raised).toHaveLength(3);
    expect(new Set(r.raised.map((x) => x.id)).size).toBe(3);
  });

  it("returns the same list when nothing changes (no re-render)", () => {
    const s = stepAlerts([], [low], 0).alerts;
    expect(stepAlerts(s, [low], 500).alerts).toBe(s);
  });
});

describe("ackAlert", () => {
  const raise = (): Alert[] => stepAlerts([], [low], 0).alerts;

  it("marks an active alert as seen, it stays while the problem lasts", () => {
    const s = ackAlert(raise(), raise()[0].id);
    expect(s).toHaveLength(1);
    expect(s[0].acked).toBe(true);
  });

  it("a cleared alert leaves the list when acknowledged", () => {
    let s = raise();
    s = stepAlerts(s, [], 0).alerts;
    s = stepAlerts(s, [], REARM_MS).alerts;
    expect(ackAlert(s, s[0].id)).toEqual([]);
  });

  it("an acked alert that clears leaves the list by itself", () => {
    let s = ackAlert(raise(), raise()[0].id);
    s = stepAlerts(s, [], 0).alerts;
    expect(stepAlerts(s, [], REARM_MS).alerts).toEqual([]);
  });
});

describe("streamLossPercent", () => {
  it("lost / (received + lost) over the last 5 s", () => {
    // 8 snapshots arrived, one of them after a gap of 2
    const gaps = [0, 0, 0, 2, 0, 0, 0, 0].map((lost, i) => ({ at: 1000 + i * 200, lost }));
    expect(streamLossPercent(gaps, 2400)).toBeCloseTo(20); // 2 / 10
  });

  it("forgets what is older than 5 s, and is null with no data", () => {
    expect(streamLossPercent([{ at: 0, lost: 5 }, { at: 6000, lost: 0 }], 6000)).toBe(0);
    expect(streamLossPercent([], 6000)).toBeNull();
  });
});

describe("review fixes", () => {
  const lost = { drone_id: 1, kind: "link_lost" as const, severity: "critical" as const, text: "link lost: x" };
  const degraded = { drone_id: 1, kind: "link_degraded" as const, severity: "warning" as const, text: "link degraded: 98 %" };

  it("no 'degraded' right after an outage: the gap it counts IS the outage", () => {
    let s = stepAlerts([], [lost], 0).alerts;
    const after = stepAlerts(s, [degraded], 1000); // link back, the first packet carries a huge gap
    expect(after.raised).toEqual([]);
    s = stepAlerts(after.alerts, [degraded], 1000 + REARM_MS).alerts; // link lost is over now
    expect(s.map((a) => a.kind)).toContain("link_degraded");
  });

  it("degraded for another drone is not held back", () => {
    const s = stepAlerts([], [lost], 0).alerts;
    expect(stepAlerts(s, [{ ...degraded, drone_id: 2 }], 1000).raised).toHaveLength(1);
  });

  it("a running alert shows the newest text", () => {
    const s = stepAlerts([], [low], 0).alerts;
    const next = stepAlerts(s, [{ ...low, text: "battery low: 22 %" }], 500).alerts;
    expect(next[0].text).toBe("battery low: 22 %");
    expect(next[0].id).toBe(s[0].id);
  });

  it("trimming a long list never drops a running alert (it would fire again)", () => {
    const running = stepAlerts([], [lost], 0).alerts[0];
    const old: Alert[] = Array.from({ length: MAX_ALERTS }, (_, i) => ({
      ...low, drone_id: 100 + i, id: `x${i}`, raisedAt: 0, acked: false, clearSince: 0, cleared: true,
    }));
    const r = stepAlerts([running, ...old], [lost, low], 10);
    expect(r.alerts).toHaveLength(MAX_ALERTS);
    expect(r.alerts.some((a) => a.id === running.id)).toBe(true);
    expect(r.raised.map((a) => a.kind)).toEqual(["battery_low"]);
  });
});
