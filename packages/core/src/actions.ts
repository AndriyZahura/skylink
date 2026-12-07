// Which command buttons make sense right now. Only a convenience for the operator:
// the bridge and ArduPilot still check every command and can refuse it.
// "On the ground or in the air?" comes from the drone itself (landed_state), never
// from our own guess: the drone is the source of truth (user's decision, Lesson 6).
import { hasFix } from "./geo.ts";
import type { Action, Snapshot } from "./protocol.ts";

/** hasRoute: the bridge has told us a route this drone accepted. Start and Resume
 *  need one: never start without knowing what (user, 2026-12-07). */
export function allowedActions(snap: Snapshot, linkOk: boolean, hasRoute: boolean): Set<Action> {
  const { armed, landed_state, mode } = snap.status;
  if (!linkOk || armed === null || landed_state === null) return new Set(); // not heard: no guessing
  if (landed_state !== "ON_GROUND") { // TAKEOFF, IN_AIR, LANDING
    const inAir: Action[] = ["hold", "rtl", "land"];
    if (hasRoute && mode !== "AUTO") inAir.push("resume"); // AUTO = already flying the route
    return new Set(inAir);
  }
  const onGround: Action[] = armed ? ["disarm", "takeoff"] : ["arm"];
  if (hasRoute) onGround.push("start");
  return new Set(onGround);
}

/** Routes change only on the ground or while holding, never under a drone flying one
 *  (user, spec 8.4). Holding = GUIDED in the air (Hold, user 2026-12-07); TAKEOFF is
 *  GUIDED too for a moment during Start, so it doesn't count. The bridge checks the same. */
export function canUploadRoute(snap: Snapshot, linkOk: boolean): boolean {
  const { landed_state, mode, armed } = snap.status;
  if (!linkOk || landed_state === null || !hasFix(snap.position)) return false;
  if (mode === "AUTO" && armed) return false; // flying its route, or just starting it (still ON_GROUND ~1 s)
  return landed_state === "ON_GROUND" || (landed_state === "IN_AIR" && mode === "GUIDED");
}
