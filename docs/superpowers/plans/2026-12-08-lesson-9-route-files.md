# Lesson 9: Route Files Implementation Plan

> **For agentic workers:** executed natively (superpowers:executing-plans), one review of the whole lesson at the end.

**Goal:** The operator loads a route file into the editor draft (`.plan`, `.waypoints`, `.kml`) and saves the drone's accepted route as `.plan` or `.waypoints`.

**Architecture:** Readers and writers are pure functions in `@skylink/core` (`routefiles.ts`, no DOM: KML is read with regular expressions, not DOMParser). The page (`RouteFiles.tsx`) only picks the file, shows notes and warnings, and downloads. An import only fills the draft; the drone gets it only through the Lesson 8 Upload.

**Tech stack:** TypeScript, React 19, zustand, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (§2 item 3–4, §8 far-away imports, §10 round-trip test, §11 Lesson 9).

## Global constraints

- Lat first in every Waypoint. `.plan` params and `.waypoints` columns are lat first; KML is `lon,lat[,alt]`: swap once, in the KML reader.
- 1–50 points, alt_m 2–120 (the bridge checks the same).
- Heights (user, 2026-12-08): only "above home" heights are kept (MAVLink frame 3 or 6). Sea-level, terrain or missing heights (all KML) come in as NaN = an empty height box; the page says why.
- A file never goes to the drone directly: it replaces the draft, the operator checks it and presses Upload.
- No new dependencies. `core` stays free of React, DOM and Node APIs.

## Decisions (Claude's calls, open to change)

- Format by content, not by file name: `{` → `.plan`, `QGC WPL` → `.waypoints`, `<` → KML.
- Items that are not route points (take off, RTL, land, others, QGC survey "ComplexItem") are skipped and counted in a note. The `.waypoints` home line (index 0) is skipped without a note.
- Errors name the line (`.waypoints`) or the item (`.plan`, KML point): bad column count, bad JSON, position out of range or 0/0, no points, over 50 points.
- KML: the first `LineString`; with none, every `Point` in file order; a note if there was more than one line.
- Export includes home (drone position, or point 1 with no fix) and a take off item at 10 m (`TAKEOFF_ALT_M`, same as the bridge), so the file matches what the drone flies. Home height is written as 0: we don't know it (Mission Planner and QGC replace home on upload).
- Import replaces the draft. "Undo import" puts the old draft back.
- Far-away import: if point 1 is over 5 km (`FAR_IMPORT_M`) from the drone, a warning with "Move next to drone N" (same shape in metres, point 1 at the drone) and "Undo import". No position on the drone: a note that the distance can't be checked.
- Save buttons show when the drone has an accepted route and no edit is open for it. File name `drone-<id>-route.plan` / `.waypoints`.

## Tasks

1. `geo.ts`: `distanceMeters(a, b)` (haversine) and `moveRouteTo(points, lat, lon)` (shape kept in metres from point 1). Tests first.
2. `routefiles.ts`: `readRouteFile(text): RouteImport`, `toPlan(points, home)`, `toWaypoints(points, home)`, `FAR_IMPORT_M`, `TAKEOFF_ALT_M`. Tests first, including import → export → import gives the same route (spec §10) for both formats.
3. `web/src/RouteFiles.tsx`: `LoadRouteFile` (inside the editing panel; its state dies with the panel) and `SaveRoute` (outside editing). Wire into `RouteEditor.tsx`. Styles.
4. Live check in the browser: load each format, the empty-box block, undo, far warning and move, save and load the saved file back, upload and fly.
5. Fresh review (opus), one fix pass, seeded bug, report.

## Review focus

- A KML file with namespace prefixes (`kml:coordinates`), CRLF line endings, or extra spaces inside `<coordinates>`.
- A `.waypoints` file from Mission Planner with spaces instead of tabs, or a trailing empty line.
- An import while an upload waits (the panel is frozen): Load must be off.
- A route file with heights we keep but outside 2–120 m: the box shows the number and the usual rule names the point.
- Picking the same file twice in a row (the file input fires no change event the second time unless reset).

## After the review (2026-12-08)

Fixed (each with a test that failed first):
- The far warning is worked out on every render from the draft and the drone's position, using the FARTHEST point (`farthestMeters`), not point 1 at load time. It can't go stale, it comes back after selecting another drone, and Move moves the draft as it is now.
- `.waypoints`: only the first data line is home (a note if it doesn't look like one: frame 0, command 16). Spline waypoints (82) and loiters (17, 18, 19, 31) fly to a position, so they are read as plain waypoints with a note, in both `.waypoints` and `.plan`.
- KML: comments and CDATA are removed first; an empty `<LineString/>` no longer swallows what follows; each tuple must be 2 or 3 plain decimal numbers (an empty part was read as 0). The same decimal check now guards `.waypoints` columns ("0x20" was read as 32).

Deferred (minor): see the lesson's report.
