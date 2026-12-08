// The route editor's draft: the points the operator is drawing, before any upload.
// It lives only in the page. It becomes the drone's route when the drone ACCEPTS it
// (the bridge then sends a `route` message): the drone is the source of truth.
// Pure functions that return new arrays (the store never changes an array in place).
// Lat first, like every Waypoint (user, 2026-12-07).
import type { Waypoint } from "./protocol.ts";

export const DEFAULT_ALT_M = 15;
export const MIN_ALT_M = 2; // the same limits the bridge checks (intake.py)
export const MAX_ALT_M = 120;
export const MAX_WAYPOINTS = 50;

const has = (pts: Waypoint[], i: number) => Number.isInteger(i) && i >= 0 && i < pts.length;

/** A new last point. It takes the height of the point before it (or 15 m). */
export function addPoint(pts: Waypoint[], lat: number, lon: number): Waypoint[] {
  if (pts.length >= MAX_WAYPOINTS) return pts;
  const alt_m = pts.length > 0 ? pts[pts.length - 1].alt_m : DEFAULT_ALT_M;
  return [...pts, { lat, lon, alt_m }];
}

export function movePoint(pts: Waypoint[], i: number, lat: number, lon: number): Waypoint[] {
  if (!has(pts, i)) return pts;
  return pts.map((p, j) => (j === i ? { ...p, lat, lon } : p));
}

export function removePoint(pts: Waypoint[], i: number): Waypoint[] {
  if (!has(pts, i)) return pts;
  return pts.filter((_, j) => j !== i);
}

export function setAltitude(pts: Waypoint[], i: number, alt_m: number): Waypoint[] {
  if (!has(pts, i)) return pts;
  return pts.map((p, j) => (j === i ? { ...p, alt_m } : p));
}

/** Why this draft can't be uploaded yet, in the operator's words; null = it can. */
export function draftProblem(pts: Waypoint[]): string | null {
  if (pts.length === 0) return "Add at least one point: click the map.";
  const bad = pts.findIndex((p) => !(p.alt_m >= MIN_ALT_M && p.alt_m <= MAX_ALT_M)); // NaN fails both
  if (bad >= 0) return `Point ${bad + 1}: height must be ${MIN_ALT_M}-${MAX_ALT_M} m.`;
  return null;
}
