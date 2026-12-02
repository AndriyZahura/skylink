// All page state, changed only by reduce(). Components read slices with useFleet(selector).
import { hasFix, SeqTracker, type BridgeMessage, type ConnectionState, type Snapshot,
  type TelemetrySource } from "@skylink/core";
import { create } from "zustand";

export const TRAIL_POINTS = 50; // ≈ 10 s at 5 Hz: enough to see where a drone came from
export const STALE_MS = 3000; // no snapshot for a drone this long -> its state is unknown (spec 8.3a)
const TICK_MS = 500;

export type DroneView = {
  snap: Snapshot;
  trail: [number, number][]; // [lon, lat]: GeoJSON order
  missed: number; // snapshots lost between bridge and page
  receivedAt: number; // page clock (performance.now, monotonic) when its last snapshot arrived
};

export type FleetState = {
  connection: ConnectionState;
  retryInMs: number | null;
  drones: Record<number, DroneView>;
  selectedId: number | null;
  now: number; // page clock, moved by "tick" so staleness shows even when nothing arrives
};

export type Input =
  | { kind: "message"; msg: BridgeMessage; at: number }
  | { kind: "tick"; now: number }
  | { kind: "state"; state: ConnectionState; retryInMs?: number }
  | { kind: "select"; droneId: number | null };

export const initialFleet: FleetState = {
  connection: "connecting", retryInMs: null, drones: {}, selectedId: null, now: 0,
};

export function reduce(s: FleetState, input: Input, seq: SeqTracker): FleetState {
  switch (input.kind) {
    case "state":
      return { ...s, connection: input.state, retryInMs: input.retryInMs ?? null };
    case "select":
      return { ...s, selectedId: input.droneId };
    case "tick":
      return { ...s, now: input.now };
    case "message": {
      const m = input.msg;
      if (m.type !== "snapshot") return s; // events: Lesson 9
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

export const useFleet = create<Store>((set) => ({
  ...initialFleet,
  dispatch: (input) => set((s) => reduce(s, input, seq)),
}));

/** Wires a telemetry source into the store. Returns stop. */
export function connectFleet(source: TelemetrySource): () => void {
  const { dispatch } = useFleet.getState();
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
  };
}
