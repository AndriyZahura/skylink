// All page state, changed only by reduce(). Components read slices with useFleet(selector).
import { ackAlert, alertConditions, hasFix, isGoodFix, LOSS_WINDOW_MS, SeqTracker, stepAlerts, streamLossPercent,
  type Action, type Alert, type BridgeMessage, type CommandResult, type ConnectionState, type DroneEvent,
  type DroneHealth, type GapSample, type ScreenChaos, type Snapshot, type TelemetrySource, type Waypoint,
} from "@skylink/core";
import { create } from "zustand";

export const TRAIL_POINTS = 50; // ≈ 10 s at 5 Hz: enough to see where a drone came from
export const STALE_MS = 3000; // no snapshot for a drone this long -> its state is unknown (spec 8.3a)
const TICK_MS = 500;
export const MAX_COMMANDS = 20; // the panel shows only the newest per drone; keep a few, not all
// The bridge answers every command within ~3.5 s (3 s per step). Much longer = something broke.
export const SILENT_MS = 10_000;
export const MAX_EVENTS = 200; // the event stream window: newest first, the oldest fall off

export type DroneView = {
  snap: Snapshot;
  trail: [number, number][]; // [lon, lat]: GeoJSON order
  missed: number; // snapshots lost between bridge and page
  receivedAt: number; // page clock (performance.now, monotonic) when its last snapshot arrived
  gaps: GapSample[]; // last 5 s of snapshots and the gap before each: stream-layer loss %
  hadFix: boolean; // GPS "lost" alerts need a fix to lose
};

/** One line of the event stream: from the bridge (drone events) or from the page's alert rules. */
export type EventView = {
  key: string;
  ts: number; // wall-clock ms, for showing the time
  drone_id: number;
  severity: DroneEvent["severity"];
  text: string;
  from: "drone" | "alert";
};

/** What the operator asked for: a command, or a route upload (answered the same way). */
export type Request = Action | "upload_route" | "chaos";

export type CommandView = {
  request_id: string;
  drone_id: number;
  action: Request;
  status: "pending" | CommandResult["result"];
  text: string;
  sentAt: number; // page clock (performance.now)
};

/** The route the operator is drawing for one drone (Lesson 8). Page state only: it becomes
 *  the drone's route when the drone ACCEPTS it and the bridge sends a `route` message.
 *  requestId: our upload of it is waiting for the drone's answer; the draft is frozen. */
export type Editor = { droneId: number; points: Waypoint[]; requestId: string | null };

export type FleetState = {
  connection: ConnectionState;
  retryInMs: number | null;
  drones: Record<number, DroneView>;
  selectedId: number | null;
  now: number; // page clock, moved by "tick" so staleness shows even when nothing arrives
  commands: Record<string, CommandView>; // request_id -> command; oldest first
  // drone_id -> the last route it ACCEPTED, as the bridge tells us. null = unknown (failed upload);
  // missing = the bridge never told us one (none uploaded since it started).
  routes: Record<number, Waypoint[] | null>;
  editor: Editor | null; // null = not editing
  events: EventView[]; // newest first, at most MAX_EVENTS
  eventCount: number; // gives each event a unique key
  alerts: Alert[]; // oldest first; open ones and cleared-but-not-acknowledged ones
  screenChaos: Record<number, ScreenChaos>; // the bad-link switch for bridge -> page (LossySource reads it)
  openedAt: number; // page clock when the bridge connection last opened: no snapshot is "late" before it
};

export type Input =
  | { kind: "message"; msg: BridgeMessage; at: number }
  | { kind: "tick"; now: number; wall?: number } // wall: Date.now(), only to stamp alert events
  | { kind: "ack"; id: string }
  | { kind: "screen-chaos"; droneId: number; dropPercent: number; cutS: number; at: number }
  | { kind: "state"; state: ConnectionState; retryInMs?: number }
  | { kind: "select"; droneId: number | null }
  | { kind: "sent"; request_id: string; drone_id: number; action: Request; ok: boolean; at: number }
  | { kind: "edit-start"; droneId: number }
  | { kind: "edit-cancel" } // closes the draft; sends nothing to the drone
  | { kind: "draft"; points: Waypoint[] };

export const initialFleet: FleetState = {
  connection: "connecting", retryInMs: null, drones: {}, selectedId: null, now: 0, commands: {}, routes: {}, editor: null,
  events: [], eventCount: 0, alerts: [], screenChaos: {}, openedAt: 0,
};

export function reduce(s: FleetState, input: Input, seq: SeqTracker): FleetState {
  switch (input.kind) {
    case "state": {
      // The bridge answers on the connection that asked. That one is gone, so no answer will come.
      const commands = input.state === "open" ? s.commands : endPending(s.commands, "connection lost");
      return {
        ...s,
        connection: input.state,
        openedAt: input.state === "open" ? s.now : s.openedAt,
        retryInMs: input.retryInMs ?? null,
        commands,
        editor: unfreeze(s.editor, commands),
        // A new connection may be a restarted bridge that knows no routes. Forget ours: right
        // after "open" the bridge sends every route it does know.
        routes: input.state === "open" ? {} : s.routes,
      };
    }
    case "sent": {
      const { request_id, drone_id, action, ok, at } = input;
      const cmd: CommandView = ok
        ? { request_id, drone_id, action, status: "pending", text: "", sentAt: at }
        : { request_id, drone_id, action, status: "no_answer", text: "not connected", sentAt: at };
      const all = Object.entries({ ...s.commands, [request_id]: cmd });
      // Our draft went out: freeze it until the drone answers.
      const ours = ok && action === "upload_route" && s.editor?.droneId === drone_id;
      return {
        ...s,
        commands: Object.fromEntries(all.slice(-MAX_COMMANDS)),
        editor: ours ? { ...s.editor!, requestId: request_id } : s.editor,
      };
    }
    case "select":
      return { ...s, selectedId: input.droneId };
    case "edit-start":
      return { ...s, editor: { droneId: input.droneId, points: s.routes[input.droneId] ?? [], requestId: null } };
    case "edit-cancel":
      return { ...s, editor: null };
    case "draft":
      if (!s.editor || s.editor.requestId !== null) return s; // not editing, or frozen by an upload
      return { ...s, editor: { ...s.editor, points: input.points } };
    case "tick": {
      const commands = endSilent(s.commands, input.now);
      return checkAlerts({ ...s, now: input.now, commands, editor: unfreeze(s.editor, commands) }, input.wall ?? 0);
    }
    case "ack":
      return { ...s, alerts: ackAlert(s.alerts, input.id) };
    case "screen-chaos": {
      const { droneId, dropPercent, cutS, at } = input;
      const screenChaos = { ...s.screenChaos };
      if (dropPercent === 0 && cutS === 0) delete screenChaos[droneId];
      else screenChaos[droneId] = { dropPercent, cutUntil: cutS > 0 ? at + cutS * 1000 : 0 };
      return { ...s, screenChaos };
    }
    case "message": {
      const m = input.msg;
      if (m.type === "command_result") {
        if (s.editor && m.request_id === s.editor.requestId) {
          // ACCEPTED: the drone holds it now, and the `route` message that follows draws it.
          // Anything else: keep the draft, so the operator can fix it and try again.
          s = { ...s, editor: m.result === "accepted" ? null : { ...s.editor, requestId: null } };
        }
        const cmd = s.commands[m.request_id];
        if (!cmd) return s; // not ours (or long forgotten)
        return { ...s, commands: { ...s.commands, [m.request_id]: { ...cmd, status: m.result, text: m.text } } };
      }
      if (m.type === "route") return { ...s, routes: { ...s.routes, [m.drone_id]: m.waypoints } };
      if (m.type === "event") {
        return addEvents(s, [{ ts: m.ts, drone_id: m.drone_id, severity: m.severity, text: m.text, from: "drone" }]);
      }
      if (m.type !== "snapshot") return s;
      const gap = seq.see(m.drone_id, m.seq);
      const old = s.drones[m.drone_id];
      const gaps = [...(old?.gaps ?? []), { at: input.at, lost: gap }].filter((g) => g.at > input.at - LOSS_WINDOW_MS);
      return {
        ...s,
        now: Math.max(s.now, input.at),
        drones: {
          ...s.drones,
          [m.drone_id]: {
            snap: m, trail: nextTrail(old?.trail ?? [], m), missed: seq.missed(m.drone_id), receivedAt: input.at,
            gaps, hadFix: (old?.hadFix ?? false) || isGoodFix(m.gps.fix),
          },
        },
      };
    }
  }
}

/** What the page knows about one drone's health now (both link layers, spec §8.3a). */
export function droneHealth(v: DroneView, now: number, openedAt = 0): DroneHealth {
  const { snap } = v;
  return {
    drone_id: snap.drone_id,
    // Right after a reconnect the bridge sends every drone at once; until then none is "late".
    snapshotAgeMs: now - Math.max(v.receivedAt, openedAt),
    connected: snap.link.connected,
    heartbeatAgeS: snap.link.heartbeat_age_s,
    bridgeLoss: snap.link.loss_percent,
    streamLoss: streamLossPercent(v.gaps, now),
    batteryPct: snap.battery.pct,
    gpsFix: snap.gps.fix,
    hadFix: v.hadFix,
  };
}

/** Runs the alert rules for every drone; new and ended alerts also go into the event stream. */
function checkAlerts(s: FleetState, wall: number): FleetState {
  // Bridge connection down: we know nothing about any drone, and N "link lost" alerts would only
  // repeat what the top bar already says once. Alerts wait (frozen) until it is back.
  if (s.connection !== "open") return s;
  const conditions = Object.values(s.drones).flatMap((v) => alertConditions(droneHealth(v, s.now, s.openedAt)));
  const r = stepAlerts(s.alerts, conditions, s.now);
  if (r.alerts === s.alerts) return s;
  const lines: Omit<EventView, "key">[] = [
    ...r.raised.map((a) => ({ ts: wall, drone_id: a.drone_id, severity: a.severity, text: `ALERT ${a.text}`, from: "alert" as const })),
    ...r.cleared.map((a) => ({ ts: wall, drone_id: a.drone_id, severity: "info" as const, text: `cleared: ${a.text}`, from: "alert" as const })),
  ];
  return addEvents({ ...s, alerts: r.alerts }, lines);
}

function addEvents(s: FleetState, lines: Omit<EventView, "key">[]): FleetState {
  if (lines.length === 0) return s;
  let n = s.eventCount;
  const added = lines.map((l) => ({ ...l, key: String(n++) })).reverse(); // newest first
  return { ...s, events: [...added, ...s.events].slice(0, MAX_EVENTS), eventCount: n };
}

/** The upload we wait for has ended without an answer (connection lost, bridge silent): unfreeze. */
function unfreeze(editor: Editor | null, commands: Record<string, CommandView>): Editor | null {
  if (!editor || editor.requestId === null || commands[editor.requestId]?.status === "pending") return editor;
  return { ...editor, requestId: null };
}

function endPending(commands: Record<string, CommandView>, text: string): Record<string, CommandView> {
  const out: Record<string, CommandView> = {};
  for (const [id, c] of Object.entries(commands)) {
    out[id] = c.status === "pending" ? { ...c, status: "no_answer", text } : c;
  }
  return out;
}

/** Pending for too long: the bridge broke without telling us. Same object if nothing changed. */
function endSilent(commands: Record<string, CommandView>, now: number): Record<string, CommandView> {
  const silent = Object.values(commands).some((c) => c.status === "pending" && now - c.sentAt > SILENT_MS);
  if (!silent) return commands;
  const out: Record<string, CommandView> = {};
  for (const [id, c] of Object.entries(commands)) {
    out[id] = c.status === "pending" && now - c.sentAt > SILENT_MS ? { ...c, status: "no_answer", text: "bridge silent" } : c;
  }
  return out;
}

/** The draft the map may change now: open, its drone selected (so the operator sees the panel
 *  they are editing), and no upload of it waiting for the drone. Otherwise null. */
export function editableDraft(s: FleetState): Editor | null {
  const e = s.editor;
  return e && e.requestId === null && s.selectedId === e.droneId ? e : null;
}

/** The newest command for this drone, if any. Bad-link (chaos) answers are kept apart
 *  (chaos = true): a test switch must not hide how a real command or upload ended. */
export function latestCommand(
  commands: Record<string, CommandView>, droneId: number, chaos = false,
): CommandView | undefined {
  const all = Object.values(commands); // oldest first
  for (let i = all.length - 1; i >= 0; i--) {
    if (all[i].drone_id === droneId && (all[i].action === "chaos") === chaos) return all[i];
  }
  return undefined;
}

function nextTrail(trail: [number, number][], m: Snapshot): [number, number][] {
  const { lat, lon } = m.position;
  if (!hasFix(m.position)) return trail;
  const last = trail[trail.length - 1];
  if (last && last[0] === lon && last[1] === lat) return trail; // didn't move: nothing to add
  return [...trail, [lon!, lat!] as [number, number]].slice(-TRAIL_POINTS);
}

export type LinkStatus = "ok" | "lost" | "unknown";

/** A drone's link as the page can honestly know it. No bridge, or no fresh snapshot
 *  for this drone (bridge restarted without it, or hung): we hear nothing, good or
 *  bad, so the last "ok" can't be trusted: unknown. */
export function linkStatus(
  connection: ConnectionState, view: Pick<DroneView, "snap" | "receivedAt">, now: number,
): LinkStatus {
  if (connection !== "open" || now - view.receivedAt > STALE_MS) return "unknown";
  return view.snap.link.connected ? "ok" : "lost";
}

type Store = FleetState & { dispatch(input: Input): void };

const seq = new SeqTracker();
let activeSource: TelemetrySource | null = null; // where sendCommand sends; set by connectFleet

export const useFleet = create<Store>((set) => ({
  ...initialFleet,
  dispatch: (input) => set((s) => reduce(s, input, seq)),
}));

/** Wires a telemetry source into the store. Returns stop. */
export function connectFleet(source: TelemetrySource): () => void {
  const { dispatch } = useFleet.getState();
  activeSource = source;
  // Monotonic page clock: ages must not jump when the computer's wall clock is changed.
  const timer = setInterval(() => {
    // A background tab may run this only once a minute; a replay must deliver what is due
    // first, or every drone would look a minute old and "link lost" (Lesson 12).
    source.poll?.();
    dispatch({ kind: "tick", now: performance.now(), wall: Date.now() });
  }, TICK_MS);
  const stop = source.start({
    onMessage: (msg) => dispatch({ kind: "message", msg, at: performance.now() }),
    onState: (state, retryInMs) => {
      if (state === "open") seq.reset(); // new connection: old seq numbers mean nothing
      dispatch({ kind: "state", state, retryInMs });
    },
  });
  return () => {
    clearInterval(timer);
    stop();
    if (activeSource === source) activeSource = null;
  };
}

/** Sends one command. Its answer arrives later as a command_result message. */
export function sendCommand(droneId: number, action: Action): void {
  const request_id = crypto.randomUUID();
  const ok = activeSource?.send({ type: "command", request_id, drone_id: droneId, action }) ?? false;
  useFleet.getState().dispatch({ kind: "sent", request_id, drone_id: droneId, action, ok, at: performance.now() });
}

/** The bad-link switch, drone -> bridge layer: the bridge drops MAVLink packets (live mode only). */
export function sendChaos(droneId: number, dropPercent: number, cutS: number): void {
  const request_id = crypto.randomUUID();
  const ok = activeSource?.send({ type: "chaos", request_id, drone_id: droneId, drop_percent: dropPercent, cut_s: cutS }) ?? false;
  useFleet.getState().dispatch({ kind: "sent", request_id, drone_id: droneId, action: "chaos", ok, at: performance.now() });
}

/** The bad-link switch, bridge -> page layer: this page drops the messages (LossySource). */
export function setScreenChaos(droneId: number, dropPercent: number, cutS: number): void {
  useFleet.getState().dispatch({ kind: "screen-chaos", droneId, dropPercent, cutS, at: performance.now() });
}

/** For LossySource: the switch as the store holds it now. */
export const screenChaosFor = (droneId: number): ScreenChaos | undefined => useFleet.getState().screenChaos[droneId];

/** Sends a route. The answer is a command_result; if accepted, a `route` message follows for everyone. */
export function uploadRoute(droneId: number, waypoints: Waypoint[]): void {
  const request_id = crypto.randomUUID();
  const ok = activeSource?.send({ type: "upload_route", request_id, drone_id: droneId, waypoints }) ?? false;
  useFleet.getState().dispatch({
    kind: "sent", request_id, drone_id: droneId, action: "upload_route", ok, at: performance.now(),
  });
}
