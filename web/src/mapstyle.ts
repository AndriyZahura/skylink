// Picks the map style: OpenFreeMap when reachable, else a blank map so drones still show.
import type { StyleSpecification } from "maplibre-gl";

export const STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
export const STYLE_TIMEOUT_MS = 3000; // a network with no route out can hang for minutes

export const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "bg", type: "background", paint: { "background-color": "#e6e8eb" } }],
};

export async function loadStyle(
  fetchFn: (url: string, init?: RequestInit) => Promise<Response> = fetch,
  timeoutMs = STYLE_TIMEOUT_MS,
): Promise<StyleSpecification> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchFn(STYLE_URL, { signal: abort.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    // Hand MapLibre the style itself, so it doesn't fetch it a second time.
    return (await res.json()) as StyleSpecification;
  } catch (e) {
    console.warn("map tiles unreachable, using a blank map:", e);
    return BLANK_STYLE;
  } finally {
    clearTimeout(timer);
  }
}
