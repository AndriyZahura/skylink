import { LiveSource, LossySource, type TelemetrySource } from "@skylink/core";
import { setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
// The map's worker is its own file. MapLibre finds it next to its own module, which works in
// dev, but a production build doesn't copy it (Lesson 12): `?url` makes Vite ship it and
// tells us where.
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { REPLAY } from "./mode.ts";
import { loadPlayer } from "./player.ts";
import { connectFleet, screenChaosFor } from "./store.ts";
import "./styles.css";

setWorkerUrl(mapWorkerUrl);

const BRIDGE_URL = import.meta.env.VITE_BRIDGE_URL ?? "ws://127.0.0.1:8765";

// Outside React on purpose: one source for the page's whole life. LossySource is the
// bad-link switch for the bridge -> page layer: it drops messages only while it is turned on.
// The public page (VITE_MODE=replay) plays recordings instead of a bridge (Lesson 12);
// the rest of the page can't tell the two apart.
const connect = (source: TelemetrySource) => connectFleet(new LossySource(source, screenChaosFor));
if (REPLAY) {
  loadPlayer(import.meta.env.BASE_URL).then(connect).catch((e: unknown) => {
    console.error(e);
    document.title = "skylink: could not load the recordings";
  });
} else {
  connect(new LiveSource(BRIDGE_URL));
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
