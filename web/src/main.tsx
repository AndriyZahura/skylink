import { LiveSource, LossySource } from "@skylink/core";
import "maplibre-gl/dist/maplibre-gl.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectFleet, screenChaosFor } from "./store.ts";
import "./styles.css";

const BRIDGE_URL = import.meta.env.VITE_BRIDGE_URL ?? "ws://127.0.0.1:8765";

// Outside React on purpose: one connection for the page's whole life. LossySource is the
// bad-link switch for the bridge -> page layer: it drops messages only while it is turned on.
connectFleet(new LossySource(new LiveSource(BRIDGE_URL), screenChaosFor));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
