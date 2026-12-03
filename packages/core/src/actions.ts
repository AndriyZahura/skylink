// Which command buttons make sense right now. Only a convenience for the operator:
// the bridge and ArduPilot still check every command and can refuse it.
// "On the ground or in the air?" comes from the drone itself (landed_state), never
// from our own guess: the drone is the source of truth (user's decision, Lesson 6).
import type { Action, Snapshot } from "./protocol.ts";

export function allowedActions(snap: Snapshot, linkOk: boolean): Set<Action> {
  const { armed, landed_state } = snap.status;
  if (!linkOk || armed === null || landed_state === null) return new Set(); // not heard: no guessing
  if (landed_state !== "ON_GROUND") return new Set(["hold", "rtl", "land"]); // TAKEOFF, IN_AIR, LANDING
  return armed ? new Set(["disarm", "takeoff"]) : new Set(["arm"]);
}
