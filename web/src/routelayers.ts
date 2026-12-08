// Routes on the map, as GeoJSON for MapLibre: one line per drone and its numbered points.
// Pure functions, so they are tested without a map.
import type { Feature, FeatureCollection } from "geojson";
import type { FleetState } from "./store.ts";

function knownRoutes(s: FleetState) {
  return Object.entries(s.routes)
    .filter(([, wps]) => wps != null && wps.length > 0)
    .map(([id, wps]) => ({ droneId: Number(id), wps: wps! }));
}

export function routeLinesGeoJSON(s: FleetState): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: knownRoutes(s).map(({ droneId, wps }) => ({
      type: "Feature",
      geometry: { type: "LineString", coordinates: wps.map((w) => [w.lon, w.lat]) }, // GeoJSON is [lon, lat]
      properties: { drone_id: droneId },
    })),
  };
}

export function routePointsGeoJSON(s: FleetState): FeatureCollection {
  const features: Feature[] = [];
  for (const { droneId, wps } of knownRoutes(s)) {
    // The point it flies to now. `?.` on mission too: snapshots are not shape-checked yet.
    const current = s.drones[droneId]?.snap.mission?.current ?? null;
    wps.forEach((w, i) => features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [w.lon, w.lat] },
      properties: { drone_id: droneId, n: i + 1, current: i === current },
    }));
  }
  return { type: "FeatureCollection", features };
}

/** The route being drawn (Lesson 8): a dashed line, so it never looks like a route the drone holds. */
export function draftLineGeoJSON(s: FleetState): FeatureCollection {
  const pts = s.editor?.points ?? [];
  if (pts.length < 2) return { type: "FeatureCollection", features: [] };
  return {
    type: "FeatureCollection",
    features: [{ type: "Feature", geometry: { type: "LineString", coordinates: pts.map((w) => [w.lon, w.lat]) }, properties: {} }],
  };
}

/** The draft's points. `i` (from 0) tells the map which point was clicked or dragged; `n` (from 1) is the label. */
export function draftPointsGeoJSON(s: FleetState): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: (s.editor?.points ?? []).map((w, i) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [w.lon, w.lat] },
      properties: { i, n: i + 1 },
    })),
  };
}
