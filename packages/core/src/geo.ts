import type { Waypoint } from "./protocol.ts";

// Before GPS lock, autopilots report lat/lon as 0/0 ("Null Island", off West Africa).
// Treat that, and a missing coordinate, as "position unknown".
export function hasFix(p: { lat: number | null; lon: number | null }): boolean {
  if (p.lat === null || p.lon === null) return false;
  return !(p.lat === 0 && p.lon === 0);
}

const M_PER_DEG_LAT = 111_320; // about; good to well under a metre over a few hundred metres

/** The point `north_m` north and `east_m` east of (lat, lon). Flat-earth math: fine for
 *  a route a few hundred metres across, not for long distances. */
export function offsetMeters(lat: number, lon: number, north_m: number, east_m: number): { lat: number; lon: number } {
  const mPerDegLon = M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180); // meridians meet at the poles
  return { lat: lat + north_m / M_PER_DEG_LAT, lon: lon + east_m / mPerDegLon };
}

/** Lesson 7's only route (the editor comes in Lesson 8): a 40 x 24 m rectangle EAST of
 *  the drone, at 15 m. Our sim homes are 44 m apart north-south, so patrols never cross. */
export function demoPatrol(lat: number, lon: number): Waypoint[] {
  const corners: [number, number][] = [[12, 20], [12, 60], [-12, 60], [-12, 20]]; // [north_m, east_m]
  return corners.map(([n, e]) => ({ ...offsetMeters(lat, lon, n, e), alt_m: 15 }));
}

const EARTH_R_M = 6_371_000;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Straight-line distance over the earth (haversine). Good from metres to the far side
 *  of the planet: an imported file can come from anywhere. */
export function distanceMeters(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * EARTH_R_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The same route shape with point 1 at (lat, lon). The shape is kept in METRES (north
 *  and east of point 1), not in degrees: a degree of longitude is shorter far from the
 *  equator, so moving degrees would stretch the route. */
export function moveRouteTo(points: Waypoint[], lat: number, lon: number): Waypoint[] {
  if (points.length === 0) return [];
  const first = points[0];
  const mPerDegLon = M_PER_DEG_LAT * Math.cos(rad(first.lat));
  return points.map((p) => {
    const north_m = (p.lat - first.lat) * M_PER_DEG_LAT;
    const east_m = (p.lon - first.lon) * mPerDegLon;
    return { ...offsetMeters(lat, lon, north_m, east_m), alt_m: p.alt_m };
  });
}

/** How far the route's farthest point is from `from`: ANY point can be the wrong one
 *  (a swapped lat/lon on point 5), not only point 1. */
export function farthestMeters(points: Waypoint[], from: { lat: number; lon: number }): number {
  return points.reduce((far, p) => Math.max(far, distanceMeters(from, p)), 0);
}
