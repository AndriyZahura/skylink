// All page state, changed only by reduce(). Components read slices with useFleet(selector).
import { hasFix, SeqTracker, type Action, type BridgeMessage, type CommandResult,
  type ConnectionState, type Snapshot, type TelemetrySource, type Waypoint } from "@skylink/core";
import { create } from "zustand";

export const TRAIL_POINTS = 50; // ≈ 10 s at 5 Hz: enough to see where a drone came from
export const STALE_MS = 3000; // no snapshot for a drone this long -> its state is unknown (spec 8.3a)
const TICK_MS = 500;
export const MAX_COMMANDS = 20; // the panel shows only the newest per drone; keep a few, not all
// The bridge answers every command within ~3.5 s (3 s per step). Much longer = something broke.
export const SILENT_MS = 10_000;

export type DroneView = {
  snap: Snapshot;
  trail: [number, number][]; // [lon, lat]: GeoJSON order
  missed: number; // snapshots lost between bridge and page
  receivedAt: number; // page clock (performance.now, monotonic) when its last snapshot arrived
};

/** What the operator asked for: a command, or a route upload (answered the same way). */
export type Request = Action | "upload_route";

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
};

export type Input =
  | { kind: "message"; msg: BridgeMessage; at: number }
  | { kind: "tick"; now: number }
  | { kind: "state"; state: ConnectionState; retryInMs?: number }
  | { kind: "select"; droneId: number | null }
  | { kind: "sent"; request_id: string; drone_id: number; action: Request; ok: boolean; at: number }
  | { kind: "edit-start"; droneId: number }
  | { kind: "edit-cancel" } // closes the draft; sends nothing to the drone
  | { kind: "draft"; points: Waypoint[] };

export const initialFleet: FleetState = {
  connection: "connecting", retryInMs: null, drones: {}, selectedId: null, now: 0, commands: {}, routes: {}, editor: null,
};

export function reduce(s: FleetState, input: Input, seq: SeqTracker): FleetState {
  switch (input.kind) {
    case "state": {
      // The bridge answers on the connection that asked. That one is gone, so no answer will come.
      const commands = input.state === "open" ? s.commands : endPending(s.commands, "connection lost");
      return {
        ...s,
        connection: input.state,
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
      return { ...s, now: input.now, commands, editor: unfreeze(s.editor, commands) };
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
      if (m.type !== "snapshot") return s; // events: Lesson 10
      seq.see(m.drone_id, m.seq);
      const old = s.drones[m.drone_id];
      return {
        ...s,
        now: Math.max(s.now, input.at),
        drones: {
          ...s.drones,
          [m.drone_id]: {
            snap: m, trail: nextTrail(old?.trail ?? [], m), missed: seq.missed(m.drone_id), receivedAt: input.at,
          },
        },
      };
    }
  }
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

/** The newest command for this drone, if any. */
export function latestCommand(commands: Record<string, CommandView>, droneId: number): CommandView | undefined {
  const all = Object.values(commands); // oldest first
  for (let i = all.length - 1; i >= 0; i--) if (all[i].drone_id === droneId) return all[i];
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
  const timer = setInterval(() => dispatch({ kind: "tick", now: performance.now() }), TICK_MS);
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

/** Sends a route. The answer is a command_result; if accepted, a `route` message follows for everyone. */
export function uploadRoute(droneId: number, waypoints: Waypoint[]): void {
  const request_id = crypto.randomUUID();
  const ok = activeSource?.send({ type: "upload_route", request_id, drone_id: droneId, waypoints }) ?? false;
  useFleet.getState().dispatch({
    kind: "sent", request_id, drone_id: droneId, action: "upload_route", ok, at: performance.now(),
  });
}
