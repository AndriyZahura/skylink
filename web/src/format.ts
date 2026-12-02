import { hasFix } from "@skylink/core";

export const DASH = "–";

/** null means "not known": show a dash, never a fake 0. */
export function fmt(value: number | null, digits = 0, unit = ""): string {
  return value === null ? DASH : `${value.toFixed(digits)}${unit}`;
}

/** "lat, lon", or a dash before GPS lock (0/0) or when a coordinate is missing. */
export function positionText(p: { lat: number | null; lon: number | null }): string {
  return hasFix(p) ? `${fmt(p.lat, 6)}, ${fmt(p.lon, 6)}` : DASH;
}
