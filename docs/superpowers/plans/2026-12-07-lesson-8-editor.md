# Lesson 8: Route Editor Implementation Plan

> **For agentic workers:** executed natively (superpowers:executing-plans), one review of the whole lesson at the end.

**Goal:** The operator draws a route on the map (click to add, drag to move, click to delete, height per point) and uploads it; the four Lesson 7 upload fixes ride along.

**Architecture:** The draft is page state only (store `editor`), edited through pure helpers in `@skylink/core` (`draft.ts`). It becomes the drone's route only when the bridge says the drone ACCEPTED it (the `route` message, as in Lesson 7). The bridge changes are in `mission.py` and `main.py`.

**Tech stack:** Python 3.14 + pymavlink (bridge), TypeScript + React 19 + zustand + MapLibre 6 (page), vitest, pytest.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (§8.4 editor + route changes, §11 Lesson 8).

## Global constraints

- Lat first everywhere; `[lon, lat]` only in GeoJSON arrays (user, 2026-12-07).
- Waypoint limits stay as the bridge checks them: 1–50 points, alt_m 2–120.
- Route changes only on the ground or while holding (GUIDED in the air). Pause → edit → upload → resume; the drone flies the new route from its first point (spec §8.4).
- The page is a convenience; the bridge and ArduPilot still check everything.
- Lesson size 1.5–2 h (user, 2026-12-07). Drag and per-point altitude are in (user: "Yes, let's do now").

## Decisions (Claude's calls, open to change)

- "Edit route" starts from the drone's known route if there is one, else empty.
- New points take the height of the last point, or 15 m.
- Accepted route = solid purple line; draft = dashed orange line and orange points.
- Cancel and Clear send nothing to the drone. The draft closes only when the drone ACCEPTS its upload; any other answer keeps it so the operator can fix it and try again.
- The draft belongs to one drone. Selecting another drone keeps it; the panel says which drone is being edited.
- After an accepted upload the bridge sets the drone's current item (`MAV_CMD_DO_SET_MISSION_CURRENT`, 224).
  Ruling (live, 2026-12-07): in the air → point 1 (item 2); on the ground → the take off item (1). Setting item 2 on the
  ground made Start fail: "Auto: Missing Takeoff Cmd" (ArduPilot enters AUTO on the ground only at a take off).
  `MissionUpload` asks `is_flying()` at the ACK, not at the start. Cost if wrong: Start or Resume flies the wrong leg.
- "Upload demo patrol" button goes (the editor replaces it); `demoPatrol` stays in core for the Lesson 11 demo flights.

## Task 1: bridge upload fixes

Files: `bridge/skylink_bridge/mission.py`, `link.py`, `main.py`; tests `test_mission.py`, `test_main.py`, `fakes.py`.

- `MissionUpload(send_count, send_item, set_current)`; on ACCEPTED call `set_current(FIRST_WP_SEQ)`. Link: `set_current = lambda seq: send_command(224, [seq, 0, 0, 0, 0, 0, 0])`.
  Test `test_accepted_upload_sets_current_to_point_1`.
- `on_ack(INVALID_SEQUENCE=13)` while pending: ignored, upload goes on. Test `test_invalid_sequence_ack_is_ignored`.
- No-answer texts name route points: `drone stopped asking after point 1 of 2` / `after the takeoff item` / `after the home slot`; overall cap: `upload took over 8 s (drone asked for k of n points)`.
- `_upload_check`: `not link.receiving` → `"link is down"`, first check. Test `test_upload_to_a_drone_with_link_down_is_refused_and_keeps_the_route`.

## Task 2: core draft helpers

File `packages/core/src/draft.ts` (+ test, export from index):
`DEFAULT_ALT_M = 15`, `MIN_ALT_M = 2`, `MAX_ALT_M = 120`, `MAX_WAYPOINTS = 50`;
`addPoint(pts, lat, lon)`, `movePoint(pts, i, lat, lon)`, `removePoint(pts, i)`, `setAltitude(pts, i, alt)`, `draftProblem(pts): string | null`. All return new arrays; out-of-range index → same array; add past 50 → same array.

## Task 3: page

- store: `editor: { droneId, points, requestId } | null`; inputs `edit-start`, `edit-cancel`, `draft`; `sent` for upload_route sets `requestId`; `command_result` accepted for that id → `editor = null`, other results → `requestId = null`; connection lost → `requestId = null`.
- `routelayers.ts`: `draftLineGeoJSON`, `draftPointsGeoJSON`.
- `MapView.tsx`: draft layers; click on map adds, click on a draft point deletes, drag a draft point moves it (mousedown on layer + map mousemove/mouseup), all only while editing.
- `RouteEditor.tsx` (new): Edit route / list with height input and × per point / Clear / Cancel / Upload route, hints. CommandBar drops the demo button.

## Task 4: live check on SITL, review, seeded bug, docs/protocol.md

## Review focus

1. Drag fires a click on mouseup → would add or delete a point by accident.
2. Map click on a drone while editing → selects AND adds a point.
3. Altitude input typed empty / "abc" → NaN reaches the bridge.
4. Upload answered after the operator pressed Cancel and Edit again.
5. Set-current refused by ArduPilot (old firmware) → nothing shows; the current point on the map is the truth.
