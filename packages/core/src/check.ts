// Runtime checks on what the bridge sends. TypeScript types vanish when the code runs,
// so a field the page relies on is checked before use (the bridge does the same for us).
import { COMMAND_RESULTS, type BridgeMessage, type Waypoint } from "./protocol.ts";

type Obj = Record<string, unknown>;

const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

function isWaypoint(x: unknown): x is Waypoint {
  return isObj(x) && isNum(x.lat) && isNum(x.lon) && isNum(x.alt_m);
}

/** The message if it has the fields the page uses, else null (skip it).
 *  Snapshots and events only need a string type for now. */
export function checkMessage(x: unknown): BridgeMessage | null {
  if (!isObj(x) || typeof x.type !== "string") return null;
  switch (x.type) {
    case "command_result":
      return typeof x.request_id === "string" && typeof x.text === "string" && typeof x.action === "string" &&
        (x.drone_id === null || isNum(x.drone_id)) &&
        (COMMAND_RESULTS as readonly unknown[]).includes(x.result)
        ? (x as BridgeMessage) : null;
    case "route":
      return isNum(x.drone_id) &&
        (x.waypoints === null || (Array.isArray(x.waypoints) && x.waypoints.every(isWaypoint)))
        ? (x as BridgeMessage) : null;
    default:
      return x as BridgeMessage;
  }
}
