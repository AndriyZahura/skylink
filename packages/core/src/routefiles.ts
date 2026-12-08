// Route files (Lesson 9): read a .plan / .waypoints / .kml file into draft points, and write
// the drone's route as .plan / .waypoints. Pure functions on text: no DOM (KML is read with
// regular expressions), so the Step 2 app can reuse them.
//
// Lat first in every Waypoint. .plan params and .waypoints columns are lat first too; KML is
// "lon,lat[,alt]", and is swapped in ONE place: readKml.
//
// Heights (you, 2026-12-08): only "above home" heights are kept. A height above sea level or
// terrain, or no height (KML), comes in as NaN = an empty height box, so the usual
// "height must be 2-120 m" rule blocks Upload until the operator types one.
import { MAX_WAYPOINTS } from "./draft.ts";
import type { Waypoint } from "./protocol.ts";

export const TAKEOFF_ALT_M = 10; // the take off item the bridge adds (commands.py TAKEOFF_ALT_M)
export const FAR_IMPORT_M = 5_000; // spec §8: warn when an import is this far from the drone

export type RouteFormat = "plan" | "waypoints" | "kml";
export type RouteImport =
  | { ok: true; format: RouteFormat; points: Waypoint[]; notes: string[] }
  | { ok: false; error: string };

type Home = { lat: number; lon: number };

const NAV_WAYPOINT = 16;
const NAV_TAKEOFF = 22;
const FRAME_GLOBAL = 0; // above sea level
const ABOVE_HOME_FRAMES = [3, 6]; // MAV_FRAME_GLOBAL_RELATIVE_ALT (+ _INT)
const COMMAND_NAMES: Record<number, string> = { 20: "RTL", 21: "land", 22: "take off" };
// Items that also fly to a position: read as plain waypoints, so no point of the route is lost.
const AS_PLAIN: Record<number, string> = { 17: "loiter", 18: "loiter", 19: "loiter", 31: "loiter", 82: "spline waypoint" };
const DECIMAL = /^[+-]?\d+(\.\d+)?([eE][+-]?\d+)?$/; // Number() also takes "", "0x20", "Infinity"

class FileError extends Error {}

const validPosition = (lat: unknown, lon: unknown): boolean =>
  typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon)
  && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0); // 0/0 = no GPS fix

/** Collects the points and the things the operator should know about. */
class Collector {
  points: Waypoint[] = [];
  skipped: string[] = [];
  asPlain: string[] = [];
  notAboveHome = 0;
  notes: string[] = [];

  point(where: string, lat: unknown, lon: unknown, alt: unknown, aboveHome: boolean) {
    if (!validPosition(lat, lon)) throw new FileError(`${where}: position is not a valid lat/lon.`);
    const keep = aboveHome && typeof alt === "number" && Number.isFinite(alt);
    if (!keep) this.notAboveHome++;
    this.points.push({ lat: lat as number, lon: lon as number, alt_m: keep ? (alt as number) : NaN });
  }

  finish(format: RouteFormat): RouteImport {
    const n = this.points.length;
    if (n === 0) return { ok: false, error: "No route points in this file." };
    if (n > MAX_WAYPOINTS) return { ok: false, error: `This file has ${n} route points; the limit is ${MAX_WAYPOINTS}.` };
    const notes: string[] = [];
    if (this.skipped.length > 0) {
      const k = this.skipped.length;
      const names = [...new Set(this.skipped)].join(", ");
      notes.push(k === 1 ? `Skipped 1 item that is not a route point (${names}).`
        : `Skipped ${k} items that are not route points (${names}).`);
    }
    if (this.asPlain.length > 0) {
      const k = this.asPlain.length;
      const names = [...new Set(this.asPlain)].join(", ");
      notes.push(k === 1 ? `Read 1 item as a plain waypoint (${names}).` : `Read ${k} items as plain waypoints (${names}).`);
    }
    if (this.notAboveHome > 0 && format !== "kml") {
      const k = this.notAboveHome;
      notes.push(k === 1 ? "1 point had a height above sea level or terrain: type a height above home for it."
        : `${k} points had heights above sea level or terrain: type a height above home for each.`);
    }
    return { ok: true, format, points: this.points, notes: [...notes, ...this.notes] };
  }
}

/** Reads any of the three formats. The format is found from the text, not the file name. */
export function readRouteFile(text: string): RouteImport {
  const t = text.replace(/^﻿/, "").trimStart();
  try {
    if (t.startsWith("{")) return readPlan(t);
    if (t.startsWith("QGC WPL")) return readWaypoints(t);
    if (t.startsWith("<")) return readKml(t);
  } catch (e) {
    if (e instanceof FileError) return { ok: false, error: e.message };
    throw e;
  }
  return { ok: false, error: "Unknown file: expected a .plan, .waypoints or .kml route." };
}

// ---- QGroundControl .plan (JSON) ----

function readPlan(text: string): RouteImport {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new FileError("Not a valid .plan file (broken JSON).");
  }
  const items = (doc as { mission?: { items?: unknown } } | null)?.mission?.items;
  if (!Array.isArray(items)) throw new FileError("Not a valid .plan file (no mission items).");
  const c = new Collector();
  items.forEach((raw, i) => {
    const item = (raw ?? {}) as { type?: string; complexItemType?: string; command?: number; frame?: number; params?: unknown[] };
    if (item.type === "ComplexItem") return void c.skipped.push(item.complexItemType ?? "complex item");
    if (!isRoutePoint(c, item.command)) return;
    const p = Array.isArray(item.params) ? item.params : [];
    c.point(`Item ${i + 1}`, p[4], p[5], p[6], ABOVE_HOME_FRAMES.includes(item.frame as number));
  });
  return c.finish("plan");
}

export function toPlan(points: Waypoint[], home: Home): string {
  const simple = (command: number, frame: number, lat: number, lon: number, alt: number, id: number) => ({
    type: "SimpleItem", autoContinue: true, command, doJumpId: id, frame,
    params: [0, 0, 0, null, lat, lon, alt], Altitude: alt, AltitudeMode: 1, AMSLAltAboveTerrain: null,
  });
  const plan = {
    fileType: "Plan", groundStation: "skylink", version: 1,
    geoFence: { circles: [], polygons: [], version: 2 },
    rallyPoints: { points: [], version: 2 },
    mission: {
      version: 2, firmwareType: 3, vehicleType: 2, cruiseSpeed: 15, hoverSpeed: 5,
      plannedHomePosition: [home.lat, home.lon, 0], // sea-level height unknown: the drone uses its real home
      items: [
        simple(NAV_TAKEOFF, 3, home.lat, home.lon, TAKEOFF_ALT_M, 1),
        ...points.map((p, i) => simple(NAV_WAYPOINT, 3, p.lat, p.lon, p.alt_m, i + 2)),
      ],
    },
  };
  return JSON.stringify(plan, null, 2) + "\n";
}

// ---- Mission Planner .waypoints (text, "QGC WPL 110") ----
// Columns: index, current, frame, command, param1-4, lat, lon, alt, autocontinue.

function readWaypoints(text: string): RouteImport {
  const c = new Collector();
  let first = true;
  text.split(/\r?\n/).forEach((line, i) => {
    if (i === 0 || line.trim() === "") return; // the header, or an empty line
    const where = `Line ${i + 1}`;
    const cols = line.trim().split(/\s+/);
    if (cols.length !== 12) throw new FileError(`${where}: expected 12 columns, found ${cols.length}.`);
    if (!cols.every((x) => DECIMAL.test(x))) throw new FileError(`${where}: not a number.`);
    const [index, , frame, command, , , , , lat, lon, alt] = cols.map(Number);
    const isFirst = first;
    first = false;
    if (isFirst && index === 0) { // home (Mission Planner always writes it first): the drone sets its own
      if (!(frame === FRAME_GLOBAL && command === NAV_WAYPOINT)) c.notes.push(`${where} was read as home, not as a route point.`);
      return;
    }
    if (!isRoutePoint(c, command)) return;
    c.point(where, lat, lon, alt, ABOVE_HOME_FRAMES.includes(frame));
  });
  return c.finish("waypoints");
}

export function toWaypoints(points: Waypoint[], home: Home): string {
  const line = (i: number, current: number, frame: number, cmd: number, lat: number, lon: number, alt: number) =>
    [i, current, frame, cmd, 0, 0, 0, 0, lat, lon, alt, 1].join("\t");
  return [
    "QGC WPL 110",
    line(0, 1, FRAME_GLOBAL, NAV_WAYPOINT, home.lat, home.lon, 0), // sea-level height unknown
    line(1, 0, 3, NAV_TAKEOFF, home.lat, home.lon, TAKEOFF_ALT_M),
    ...points.map((p, i) => line(i + 2, 0, 3, NAV_WAYPOINT, p.lat, p.lon, p.alt_m)),
  ].join("\n") + "\n";
}

// ---- KML (Google Earth): import only ----

// Also <kml:coordinates>; never a self-closing <LineString/> (it would run on to the next </LineString>).
const open = (tag: string) => `<(?:[\\w-]+:)?${tag}(?:\\s[^>]*[^/>])?>`;
const close = (tag: string) => `</(?:[\\w-]+:)?${tag}\\s*>`;
const block = (tag: string) => new RegExp(`${open(tag)}([\\s\\S]*?)${close(tag)}`, "g");

function readKml(raw: string): RouteImport {
  const text = raw.replace(/<!--[\s\S]*?-->/g, "").replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ""); // comments, descriptions
  const lines = [...text.matchAll(block("LineString"))].map((m) => m[1]);
  const c = new Collector();
  let parts: string[];
  if (lines.length > 0) {
    parts = [lines[0]];
    if (lines.length > 1) c.notes.push(`This file has ${lines.length} lines: took the first.`);
  } else {
    parts = [...text.matchAll(block("Point"))].map((m) => m[1]);
  }
  let k = 0;
  for (const part of parts) {
    for (const coords of part.matchAll(block("coordinates"))) {
      for (const tuple of coords[1].trim().split(/\s+/).filter(Boolean)) {
        k++;
        const parts = tuple.split(",");
        if (parts.length < 2 || parts.length > 3 || !parts.every((x) => DECIMAL.test(x))) {
          throw new FileError(`Point ${k}: expected lon,lat or lon,lat,alt.`);
        }
        const [lon, lat] = parts.map(Number); // KML: LON first
        c.point(`Point ${k}`, lat, lon, undefined, false);
      }
    }
  }
  if (c.points.length > 0) c.notes.push("KML has no height above home: type a height for each point.");
  return c.finish("kml");
}

/** Waypoints and the items read as waypoints go on; anything else is skipped (and counted). */
function isRoutePoint(c: Collector, command: unknown): boolean {
  if (command === NAV_WAYPOINT) return true;
  if (typeof command === "number" && command in AS_PLAIN) {
    c.asPlain.push(AS_PLAIN[command]);
    return true;
  }
  c.skipped.push(commandName(command));
  return false;
}

function commandName(command: unknown): string {
  return typeof command === "number" ? COMMAND_NAMES[command] ?? `command ${command}` : "unknown item";
}
