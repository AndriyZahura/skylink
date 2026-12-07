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
