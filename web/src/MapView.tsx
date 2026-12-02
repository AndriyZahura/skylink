import { hasFix } from "@skylink/core";
import type { Feature, FeatureCollection, Point } from "geojson";
import { LngLatBounds, MapLibreMap, type ErrorEvent, type GeoJSONSource, type MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useRef } from "react";
import { arrowImage } from "./arrow.ts";
import { loadStyle } from "./mapstyle.ts";
import { linkStatus, useFleet, type FleetState } from "./store.ts";

function dronesGeoJSON(s: FleetState): FeatureCollection {
  const features: Feature[] = [];
  for (const view of Object.values(s.drones)) {
    const { snap } = view;
    if (!hasFix(snap.position)) continue; // before GPS lock: don't draw at 0,0
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [snap.position.lon!, snap.position.lat!] },
      properties: {
        id: snap.drone_id,
        heading: snap.position.heading_deg ?? 0, // unknown heading: point north
        live: linkStatus(s.connection, view, s.now) === "ok", // grey when lost OR unknown
        selected: snap.drone_id === s.selectedId,
      },
    });
  }
  return { type: "FeatureCollection", features };
}

function trailsGeoJSON(s: FleetState): FeatureCollection {
  return {
    type: "FeatureCollection",
    features: Object.values(s.drones)
      .filter((d) => d.trail.length >= 2)
      .map((d) => ({ type: "Feature", geometry: { type: "LineString", coordinates: d.trail }, properties: {} })),
  };
}

export function MapView() {
  const container = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let map: MapLibreMap | null = null;
    let unsubscribe = () => {};
    let cancelled = false;

    loadStyle().then((style) => {
      if (cancelled || !container.current) return;
      // Created once. Updates below only swap the data, never the map.
      map = new MapLibreMap({ container: container.current, style, center: [0, 20], zoom: 1 });
      let tileErrorLogged = false;
      map.on("error", (e: ErrorEvent) => {
        if (!tileErrorLogged) console.warn("map error (logged once):", e.error?.message);
        tileErrorLogged = true;
      });

      map.on("load", () => {
        const m = map!;
        m.addImage("drone-arrow", arrowImage(), { sdf: true });
        m.addSource("trails", { type: "geojson", data: trailsGeoJSON(useFleet.getState()) });
        m.addSource("drones", { type: "geojson", data: dronesGeoJSON(useFleet.getState()) });
        m.addLayer({ id: "trails", type: "line", source: "trails",
          paint: { "line-color": "#2b6cb0", "line-width": 2, "line-opacity": 0.6 } });
        m.addLayer({ id: "selected", type: "circle", source: "drones", filter: ["==", ["get", "selected"], true],
          paint: { "circle-radius": 18, "circle-color": "rgba(0,0,0,0)", "circle-stroke-color": "#ffd400",
            "circle-stroke-width": 3 } });
        m.addLayer({ id: "drones", type: "symbol", source: "drones",
          layout: { "icon-image": "drone-arrow", "icon-size": 0.6, "icon-rotate": ["get", "heading"],
            "icon-rotation-alignment": "map", "icon-allow-overlap": true },
          paint: { "icon-color": ["case", ["get", "live"], "#1a9e4a", "#8a8f98"],
            "icon-halo-color": "#000", "icon-halo-width": 1 } });

        m.on("click", "drones", (e: MapLayerMouseEvent) => {
          const id = e.features?.[0]?.properties?.id as number | undefined;
          if (id !== undefined) useFleet.getState().dispatch({ kind: "select", droneId: id });
        });
        m.on("mouseenter", "drones", () => (m.getCanvas().style.cursor = "pointer"));
        m.on("mouseleave", "drones", () => (m.getCanvas().style.cursor = ""));

        let zoomed = false;
        const update = (s: FleetState) => {
          const drones = dronesGeoJSON(s);
          (m.getSource("drones") as GeoJSONSource).setData(drones);
          (m.getSource("trails") as GeoJSONSource).setData(trailsGeoJSON(s));
          // First time any drone has a fix: zoom to the fleet (never to 0,0).
          if (!zoomed && drones.features.length > 0) {
            const bounds = new LngLatBounds();
            for (const f of drones.features) bounds.extend((f.geometry as Point).coordinates as [number, number]);
            m.fitBounds(bounds, { padding: 80, maxZoom: 17, duration: 0 });
            zoomed = true;
          }
        };
        update(useFleet.getState());
        // Subscribe outside React: map updates don't re-render any component.
        unsubscribe = useFleet.subscribe(update);
      });
    });

    return () => {
      cancelled = true;
      unsubscribe();
      map?.remove();
    };
  }, []);

  return <div className="map" ref={container} />;
}
