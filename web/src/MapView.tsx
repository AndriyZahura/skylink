import { addPoint, hasFix, movePoint, removePoint } from "@skylink/core";
import type { Feature, FeatureCollection, Point } from "geojson";
import {
  LngLatBounds, MapLibreMap, type ErrorEvent, type GeoJSONSource, type MapLayerMouseEvent, type MapMouseEvent,
} from "maplibre-gl";
import { useEffect, useRef } from "react";
import { arrowImage } from "./arrow.ts";
import { loadStyle } from "./mapstyle.ts";
import { draftLineGeoJSON, draftPointsGeoJSON, routeLinesGeoJSON, routePointsGeoJSON } from "./routelayers.ts";
import { editableDraft, linkStatus, useFleet, type FleetState } from "./store.ts";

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
        // Routes under the drones: a solid line (the drone holds it), then numbered points; the current
        // one big and yellow. The draft (Lesson 8) is dashed orange: not the drone's route yet.
        m.addSource("route-lines", { type: "geojson", data: routeLinesGeoJSON(useFleet.getState()) });
        m.addSource("route-points", { type: "geojson", data: routePointsGeoJSON(useFleet.getState()) });
        m.addLayer({ id: "route-lines", type: "line", source: "route-lines",
          paint: { "line-color": "#7b3fa0", "line-width": 2 } });
        m.addLayer({ id: "route-points", type: "circle", source: "route-points",
          paint: { "circle-radius": ["case", ["get", "current"], 10, 7],
            "circle-color": ["case", ["get", "current"], "#ffd400", "#ffffff"],
            "circle-stroke-color": "#7b3fa0", "circle-stroke-width": 2 } });
        if (style.glyphs) { // numbers need a font; the offline blank map has none, so circles only
          m.addLayer({ id: "route-numbers", type: "symbol", source: "route-points",
            layout: { "text-field": ["to-string", ["get", "n"]], "text-size": 11, "text-allow-overlap": true,
              "text-font": ["Noto Sans Regular"] },
            paint: { "text-color": "#3b1d4f" } });
        }
        m.addSource("draft-line", { type: "geojson", data: draftLineGeoJSON(useFleet.getState()) });
        m.addSource("draft-points", { type: "geojson", data: draftPointsGeoJSON(useFleet.getState()) });
        m.addLayer({ id: "draft-line", type: "line", source: "draft-line",
          paint: { "line-color": "#dd6b20", "line-width": 3, "line-dasharray": [2, 1.5] } });
        m.addLayer({ id: "draft-points", type: "circle", source: "draft-points",
          paint: { "circle-radius": 8, "circle-color": "#ffffff", "circle-stroke-color": "#dd6b20",
            "circle-stroke-width": 3 } });
        if (style.glyphs) {
          m.addLayer({ id: "draft-numbers", type: "symbol", source: "draft-points",
            layout: { "text-field": ["to-string", ["get", "n"]], "text-size": 11, "text-allow-overlap": true,
              "text-font": ["Noto Sans Regular"] },
            paint: { "text-color": "#7a3a0c" } });
        }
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

        // --- Route editor (Lesson 8). Only the selected drone's open draft, not while it uploads. ---
        const editable = () => editableDraft(useFleet.getState());
        const setDraft = (points: ReturnType<typeof addPoint>) =>
          useFleet.getState().dispatch({ kind: "draft", points });

        // Click on a drone: only select it (checked first: a point hidden under it must survive).
        // On a draft point: delete it. Anywhere else: a new point.
        // MapLibre gives [lng, lat]; our Waypoint is lat first (user's rule), so we swap here.
        m.on("click", (e: MapMouseEvent) => {
          const ed = editable();
          if (!ed) return;
          if (m.queryRenderedFeatures(e.point, { layers: ["drones"] }).length > 0) return;
          const [hit] = m.queryRenderedFeatures(e.point, { layers: ["draft-points"] });
          if (hit) return setDraft(removePoint(ed.points, hit.properties.i as number));
          setDraft(addPoint(ed.points, e.lngLat.lat, e.lngLat.lng));
        });

        // Drag a draft point: press on it, move, let go. preventDefault stops the map from panning.
        // A drag of more than a few pixels fires no "click", so it never deletes the point.
        // The drag ends on a mouseup ANYWHERE (window): MapLibre's own "mouseup" fires only over
        // the map, so letting go over the panel left the point stuck to the cursor (review fix).
        m.on("mousedown", "draft-points", (e: MapLayerMouseEvent) => {
          const i = e.features?.[0]?.properties?.i as number | undefined;
          if (!editable() || i === undefined) return;
          e.preventDefault();
          m.getCanvas().style.cursor = "grabbing";
          const onMove = (ev: MapMouseEvent) => {
            if (ev.originalEvent.buttons === 0) return end(); // button let go where we didn't see it
            const ed = editable();
            if (ed) setDraft(movePoint(ed.points, i, ev.lngLat.lat, ev.lngLat.lng));
          };
          const end = () => {
            m.off("mousemove", onMove);
            window.removeEventListener("mouseup", end);
            m.getCanvas().style.cursor = "";
          };
          m.on("mousemove", onMove);
          window.addEventListener("mouseup", end);
        });
        m.on("mouseenter", "draft-points", () => { if (editable()) m.getCanvas().style.cursor = "move"; });
        m.on("mouseleave", "draft-points", () => (m.getCanvas().style.cursor = ""));

        let zoomed = false;
        const update = (s: FleetState) => {
          const drones = dronesGeoJSON(s);
          (m.getSource("drones") as GeoJSONSource).setData(drones);
          (m.getSource("trails") as GeoJSONSource).setData(trailsGeoJSON(s));
          (m.getSource("route-lines") as GeoJSONSource).setData(routeLinesGeoJSON(s));
          (m.getSource("route-points") as GeoJSONSource).setData(routePointsGeoJSON(s));
          (m.getSource("draft-line") as GeoJSONSource).setData(draftLineGeoJSON(s));
          (m.getSource("draft-points") as GeoJSONSource).setData(draftPointsGeoJSON(s));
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
