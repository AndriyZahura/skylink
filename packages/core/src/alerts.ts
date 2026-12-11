// Alert rules (spec §2 item 6, §8.3a). Plain functions, no React: the live page, the public
// page (no bridge) and the Step 2 tablet app all run the same rules.
//
// Two steps:
//   alertConditions(health) -> what is wrong with one drone RIGHT NOW (a level, like state);
//   stepAlerts(alerts, conditions, now) -> turns those levels into alerts that fire ONCE
//   (an edge, like an event), and end only after the problem has been gone for 5 s.

export const LINK_LOST_S = 3; // no data this long = link lost (both layers)
export const DEGRADED_PERCENT = 10; // over this % lost in 5 s = degraded
export const BATTERY_LOW_PCT = 30;
export const BATTERY_CRITICAL_PCT = 15;
export const REARM_MS = 5000; // clear this long before the same alert may fire again (user, 2026-12-09)
export const LOSS_WINDOW_MS = 5000;
export const MAX_ALERTS = 100; // over this, the oldest alerts that are OVER (not acked) are dropped

export type AlertKind = "link_lost" | "link_degraded" | "battery_low" | "battery_critical" | "gps_lost";
export type AlertSeverity = "warning" | "critical";

/** What the page knows about one drone now, from both layers (spec §8.3a). */
export type DroneHealth = {
  drone_id: number;
  snapshotAgeMs: number; // stream layer: page clock since its last snapshot
  connected: boolean; // MAVLink layer, as the bridge says
  heartbeatAgeS: number | null;
  bridgeLoss: number | null; // % lost drone -> bridge (MAVLink seq gaps)
  streamLoss: number | null; // % lost bridge -> page (snapshot seq gaps)
  batteryPct: number | null;
  gpsFix: string | null;
  hadFix: boolean; // GPS "lost" needs a fix to lose: not the first seconds after boot
};

export type Condition = { drone_id: number; kind: AlertKind; severity: AlertSeverity; text: string };

export type Alert = Condition & {
  id: string;
  raisedAt: number; // page clock
  acked: boolean; // the operator saw it ("I saw it", not "it's fixed")
  clearSince: number | null; // the condition has been false since then; null = still true
  cleared: boolean; // false for REARM_MS: this alert is over, a new one may fire
};

const GOOD_FIX = ["3D", "DGPS", "RTKf", "RTK"];
/** A fix good enough to fly a route by. */
export const isGoodFix = (fix: string | null) => fix !== null && GOOD_FIX.includes(fix);

export function alertConditions(h: DroneHealth): Condition[] {
  const out: Condition[] = [];
  const add = (kind: AlertKind, severity: AlertSeverity, text: string) =>
    out.push({ drone_id: h.drone_id, kind, severity, text });

  // Link lost: the worse of the two layers. Page layer first: if the page hears nothing,
  // what the last snapshot says about the drone is old news.
  const lost =
    h.snapshotAgeMs > LINK_LOST_S * 1000 ? `no data on this page for ${Math.floor(h.snapshotAgeMs / 1000)} s`
    : !h.connected ? "the bridge hears nothing from the drone"
    : h.heartbeatAgeS !== null && h.heartbeatAgeS > LINK_LOST_S ? `no heartbeat for ${Math.floor(h.heartbeatAgeS)} s`
    : null;
  if (lost) add("link_lost", "critical", `link lost: ${lost}`);

  // Degraded only while some data still flows: on top of "lost" it says nothing new.
  const worst = Math.max(h.bridgeLoss ?? 0, h.streamLoss ?? 0);
  if (!lost && worst > DEGRADED_PERCENT) {
    const layer = (h.bridgeLoss ?? 0) >= (h.streamLoss ?? 0) ? "drone → bridge" : "bridge → page";
    add("link_degraded", "warning", `link degraded: ${Math.round(worst)} % lost (${layer})`);
  }

  // One battery alert at a time: critical replaces low.
  const b = h.batteryPct;
  if (b !== null && b < BATTERY_CRITICAL_PCT) add("battery_critical", "critical", `battery critical: ${Math.round(b)} %`);
  else if (b !== null && b < BATTERY_LOW_PCT) add("battery_low", "warning", `battery low: ${Math.round(b)} %`);

  if (h.hadFix && h.gpsFix !== null && !isGoodFix(h.gpsFix)) add("gps_lost", "warning", `GPS fix lost (${h.gpsFix})`);
  return out;
}

const key = (x: { drone_id: number; kind: AlertKind }) => `${x.drone_id}:${x.kind}`;

/** One step of the alert list. Same array back when nothing changed (so React skips a render). */
export function stepAlerts(
  alerts: Alert[], conditions: Condition[], now: number,
): { alerts: Alert[]; raised: Alert[]; cleared: Alert[] } {
  // Right after an outage the first packet carries the whole outage as one big gap, and the
  // loss % jumps (90 %+). "Link lost" already said it: no "degraded" while that alert is open
  // (running, or less than 5 s over: the loss window is 5 s too).
  const endsNow = (a: Alert) => a.clearSince !== null && now - a.clearSince >= REARM_MS;
  const lostOpen = new Set(alerts.filter((a) => a.kind === "link_lost" && !a.cleared && !endsNow(a)).map((a) => a.drone_id));
  for (const c of conditions) if (c.kind === "link_lost") lostOpen.add(c.drone_id);
  conditions = conditions.filter((c) => !(c.kind === "link_degraded" && lostOpen.has(c.drone_id)));

  const active = new Map(conditions.map((c) => [key(c), c]));
  const raised: Alert[] = [];
  const cleared: Alert[] = [];
  let changed = false;
  const open = new Set<string>(); // keys that still have a running alert

  const next: Alert[] = [];
  for (const a of alerts) {
    if (a.cleared) { next.push(a); continue; }
    let b = a;
    const now_c = active.get(key(a));
    if (now_c) {
      // Still (or again, within 5 s) the same alert; show its newest text ("battery low: 22 %").
      if (a.clearSince !== null || a.text !== now_c.text) b = { ...a, clearSince: null, text: now_c.text };
    } else if (a.clearSince === null) {
      b = { ...a, clearSince: now };
    } else if (endsNow(a)) {
      b = { ...a, cleared: true };
      cleared.push(b);
    }
    if (b !== a) changed = true;
    if (!b.cleared) open.add(key(b));
    if (b.cleared && b.acked) { changed = true; continue; } // seen and over: nothing left to do
    next.push(b);
  }

  for (const c of conditions) {
    if (open.has(key(c))) continue;
    const a: Alert = { ...c, id: `${key(c)}:${now}`, raisedAt: now, acked: false, clearSince: null, cleared: false };
    raised.push(a);
    next.push(a);
    open.add(key(c));
    changed = true;
  }

  return { alerts: changed ? trim(next) : alerts, raised, cleared };
}

/** Over MAX_ALERTS: drop the oldest alerts that are over. Never a running one: its key would
 *  be gone, and the next step would raise it again as new. */
function trim(alerts: Alert[]): Alert[] {
  let extra = alerts.length - MAX_ALERTS;
  if (extra <= 0) return alerts;
  return alerts.filter((a) => !(a.cleared && extra-- > 0));
}

/** The operator saw it. An alert that is already over leaves the list. */
export function ackAlert(alerts: Alert[], id: string): Alert[] {
  return alerts.flatMap((a) => (a.id !== id ? [a] : a.cleared ? [] : [{ ...a, acked: true }]));
}

/** Stream-layer loss: one entry per snapshot that arrived, with the gap just before it. */
export type GapSample = { at: number; lost: number };

export function streamLossPercent(samples: GapSample[], now: number): number | null {
  const recent = samples.filter((s) => s.at > now - LOSS_WINDOW_MS);
  if (recent.length === 0) return null;
  const lost = recent.reduce((sum, s) => sum + s.lost, 0);
  return (lost / (recent.length + lost)) * 100;
}
