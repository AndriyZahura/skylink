// Before GPS lock, autopilots report lat/lon as 0/0 ("Null Island", off West Africa).
// Treat that, and a missing coordinate, as "position unknown".
export function hasFix(p: { lat: number | null; lon: number | null }): boolean {
  if (p.lat === null || p.lon === null) return false;
  return !(p.lat === 0 && p.lon === 0);
}
