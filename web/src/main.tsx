import { LiveSource } from "@skylink/core";
import "maplibre-gl/dist/maplibre-gl.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { connectFleet } from "./store.ts";
import "./styles.css";

const BRIDGE_URL = import.meta.env.VITE_BRIDGE_URL ?? "ws://127.0.0.1:8765";

// Outside React on purpose: one connection for the page's whole life.
connectFleet(new LiveSource(BRIDGE_URL));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
