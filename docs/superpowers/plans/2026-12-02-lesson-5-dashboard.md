# Lesson 5: Dashboard (map, fleet list, attitude) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A web page shows the live fleet from the bridge: drones as arrows on a map, a fleet list, and a detail panel with an attitude indicator. It reconnects to the bridge on its own.

**Architecture:** A pnpm workspace. `packages/core` is plain TypeScript with no React: the protocol types, `TelemetrySource` + `LiveSource` (WebSocket with reconnect), `SeqTracker` (per-drone stream gaps) and `hasFix`. `web/` is Vite + React: a Zustand store fed by one `reduce(state, input)` function, plus four components (top bar, fleet list, map, detail). The map is plain MapLibre GL: created once, then fed with `setData` on each update.

**Tech Stack:** Node 22 LTS (nvm, `.nvmrc`), pnpm workspace, TypeScript, Vitest, Vite, React 19, Zustand 5, MapLibre GL with OpenFreeMap tiles.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (8.3, 8.3a, 8.4), `docs/protocol.md`

## Global Constraints

- Node 22 LTS for the whole repo (`.nvmrc` = `22`). Node 20 is past its end of life and current Vite needs ≥ 20.19. With Node 22 the global `WebSocket` is stable, so `tools/ws-client` drops `--experimental-websocket`.
- Workspace packages: `@skylink/core` (`packages/core`), `@skylink/web` (`web`), `@skylink/ws-client` (`tools/ws-client`). One root `pnpm-lock.yaml`; the old `tools/ws-client/pnpm-lock.yaml` goes.
- `packages/core` never imports React, the DOM or Node APIs, except the global `WebSocket` passed in by default (React Native has the same API in Step 2).
- Bridge URL: `import.meta.env.VITE_BRIDGE_URL`, default `ws://127.0.0.1:8765`.
- Map tiles: `https://tiles.openfreemap.org/styles/liberty` (online only: the spec's trade-off). No API keys.
- Reconnect wait: 1 s, 2 s, then 5 s for every later try; back to 1 s after a successful open.
- "No fix" = lat or lon is `null`, or both are 0. Such a position is never drawn and never added to the trail.
- Trail: last 50 valid positions per drone (≈ 10 s at 5 Hz).
- Read-and-explain: Claude writes all code. The user reads and explains the reconnect logic, the store reducer, the attitude math, and says why each new file exists and which part it belongs to.
- Commits only after the user approves; no Claude attribution lines.

## Review Focus

1. A drone before GPS lock (lat/lon 0/0 or null): no arrow in the ocean off Africa, and the first map zoom isn't pulled to 0,0.
2. The bridge restarts: the page shows "reconnecting…", comes back on its own, and the stream-gap count doesn't go negative or jump by thousands.
3. 15 messages a second: the map isn't re-created, and the whole page doesn't re-render on each message.
4. `heading_deg` null: the arrow points north and the detail panel shows "–", nothing crashes.
5. No internet (tiles fail): the page still shows the drones and the list; the map is blank, not broken.

---

### Task 1: Workspace, Node 22, core basics

**Files:**
- Create: `.nvmrc`, `package.json` (root, private, scripts `test`, `dev`), `pnpm-workspace.yaml`
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/index.ts`
- Move: `tools/ws-client/protocol.ts` → `packages/core/src/protocol.ts`
- Create: `packages/core/src/geo.ts`, `packages/core/src/seq-tracker.ts`, tests `packages/core/src/*.test.ts`
- Modify: `tools/ws-client/{client.ts,format.ts,package.json}` (import from `@skylink/core`; start script `tsx client.ts`), delete `tools/ws-client/pnpm-lock.yaml`

**Interfaces:**
- Produces:
  - `hasFix(p: { lat: number | null; lon: number | null }): boolean`
  - `class SeqTracker { see(droneId: number, seq: number): number; reset(): void; missed(droneId: number): number }` — `see` returns how many were missed before this one: 0 for the first seq of a drone, `seq - prev - 1` for a forward gap, 0 when seq goes backwards (bridge restart: new baseline). `missed` is the running total.

- [ ] **Step 1:** `nvm install 22`, write `.nvmrc`, workspace files, `pnpm install`. Expected: `node -v` → `v22.x`.
- [ ] **Step 2: Write failing tests.**
  - `hasFix`: `{-35.36, 149.16}` true; `{0, 0}` false; `{null, 149}` false; `{0, 149.16}` true (only exactly 0/0 is "no fix").
  - `SeqTracker`: first seq 7 → 0; 8 → 0; 11 → 2; `missed(1) == 2`; backwards 3 after 11 → 0 and next 4 → 0; drones 1 and 2 counted apart; `reset()` → next seq of any drone → 0.
- [ ] **Step 3: Run** `pnpm -F @skylink/core test` → FAIL. **Step 4:** implement. **Step 5:** → PASS. `pnpm -F @skylink/ws-client typecheck` → clean.

### Task 2: LiveSource

**Files:**
- Create: `packages/core/src/source.ts`, `packages/core/src/source.test.ts`

**Interfaces:**
- Consumes: `BridgeMessage` (Task 1).
- Produces:
  - `type ConnectionState = "connecting" | "open" | "reconnecting"`
  - `interface SourceHandlers { onMessage(m: BridgeMessage): void; onState(s: ConnectionState, retryInMs?: number): void }`
  - `interface TelemetrySource { start(h: SourceHandlers): () => void }` — returns `stop`.
  - `class LiveSource implements TelemetrySource` — `constructor(url: string, opts?: { createSocket?: (url: string) => WebSocket; backoffMs?: number[] })`.

- [ ] **Step 1: Write failing tests** with a fake socket (records listeners, test fires `open` / `message` / `close`) and `vi.useFakeTimers()`.
  - `connects and reports states`: `start` → `onState("connecting")`; fire open → `onState("open")`.
  - `parses messages`: fire message with a snapshot JSON → `onMessage` gets the object.
  - `ignores bad JSON`: message `"not json"` → no `onMessage`, no throw, still open.
  - `reconnects with backoff`: close → `onState("reconnecting", 1000)`; after 1000 ms a new socket is created; close again → 2000; again → 5000; again → 5000.
  - `backoff resets after open`: close, reconnect, open, close → 1000 again.
  - `stop ends everything`: `stop()` closes the socket; a later close event schedules nothing; no new socket after 10 s.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement. **Step 4:** → PASS.

### Task 3: Web app + store

**Files:**
- Create: `web/package.json`, `web/index.html`, `web/vite.config.ts`, `web/tsconfig.json`, `web/src/main.tsx`
- Create: `web/src/store.ts`, `web/src/store.test.ts`

**Interfaces:**
- Consumes: `LiveSource`, `SeqTracker`, `hasFix`, types (Tasks 1–2).
- Produces:
  - `type DroneView = { snap: Snapshot; trail: [number, number][]; missed: number }` — trail points are `[lon, lat]` (GeoJSON order).
  - `type FleetState = { connection: ConnectionState; retryInMs: number | null; drones: Record<number, DroneView>; selectedId: number | null }`
  - `type Input = { kind: "message"; msg: BridgeMessage } | { kind: "state"; state: ConnectionState; retryInMs?: number } | { kind: "select"; droneId: number | null }`
  - `reduce(s: FleetState, input: Input, seq: SeqTracker): FleetState` — pure apart from the tracker. Events are ignored in L5.
  - `useFleet` — Zustand store holding `FleetState`, plus `connectFleet(source: TelemetrySource): () => void` wiring the source into `reduce`; `SeqTracker.reset()` when the state becomes `"open"`.

- [ ] **Step 1: Write failing tests** for `reduce`.
  - `stores the latest snapshot per drone`: snapshots for drones 1 and 2 → both in `drones`; a newer one for 1 replaces it.
  - `trail keeps valid positions only`: snapshots at (−35.36,149.16), (0,0), (null,null) → trail `[[149.16, −35.36]]`.
  - `trail is capped at 50`: 60 moving snapshots → 50 points, newest last.
  - `counts stream gaps`: seq 0, 1, 4 → `missed == 2`.
  - `connection state`: `{state "reconnecting", retryInMs 2000}` → stored.
  - `select`: select 2 → `selectedId == 2`; select null → null.
- [ ] **Step 2: Run** `pnpm -F @skylink/web test` → FAIL. **Step 3:** scaffold Vite app, implement the store. **Step 4:** → PASS.

### Task 4: The page

**Files:**
- Create: `web/src/App.tsx`, `web/src/TopBar.tsx`, `web/src/FleetList.tsx`, `web/src/DetailPanel.tsx`, `web/src/AttitudeIndicator.tsx`, `web/src/attitude.ts`, `web/src/attitude.test.ts`, `web/src/MapView.tsx`, `web/src/arrow.ts`, `web/src/styles.css`
- Create: `.claude/launch.json` (configuration `web`: `pnpm -F @skylink/web dev`, port 5173)

**Interfaces:**
- Consumes: `useFleet`, `hasFix`.
- Produces: `horizonTransform(roll_deg: number | null, pitch_deg: number | null): string` in `attitude.ts` — SVG transform for the horizon group: `rotate(-roll) translate(0, pitch × 3 px)`, pitch clamped to ±30°, `null` treated as 0. Positive roll (right wing down) turns the horizon counter-clockwise; positive pitch (nose up) moves it down.

- [ ] **Step 1: Write failing test** `attitude.test.ts`: `(0, 0)` → `"rotate(0) translate(0 0)"`; `(30, 0)` → `"rotate(-30) translate(0 0)"`; `(0, 10)` → `"rotate(0) translate(0 30)"`; `(0, 50)` → `translate(0 90)` (clamped); `(null, null)` → same as `(0, 0)`.
- [ ] **Step 2: Run** → FAIL. **Step 3:** implement `attitude.ts`, then the components:
  - Layout per spec 8.4: top bar (LIVE, drone count, "connected" / "reconnecting in N s…"), fleet list left, map middle, detail bottom. Event stream area left out until Lesson 9.
  - Each component subscribes to only the slice it shows (Zustand selectors), so one drone's update doesn't re-render everything.
  - `MapView`: one `maplibregl.Map` in a ref, created once. A GeoJSON source `drones` (points with `heading`, `connected`, `id`, `selected`) and `trails` (lines), updated with `setData`. The arrow is an SDF image drawn on a canvas (`arrow.ts`), `icon-rotate` = heading (null → 0), `icon-rotation-alignment: map`, `icon-color` green when connected, grey when not, ring for the selected one. A click on an arrow selects that drone. The map zooms to the drones the first time at least one has a fix (never to 0,0). Tile errors are caught and logged once.
  - `DetailPanel`: the selected drone's groups from the snapshot, `null` → "–", stream gaps, and `AttitudeIndicator` (an SVG circle: sky/ground halves inside a `<g transform={horizonTransform(...)}>`, fixed aircraft symbol on top, roll/pitch numbers below).
- [ ] **Step 4: Run** `pnpm test` (all packages) → PASS; `pnpm -r typecheck` → clean.

### Task 5: Live check in the browser

- [ ] **Step 1:** fleet up, `uv run bridge`, `preview_start web`. Expected: 3 green arrows next to each other at CMAC (−35.363, 149.165), list shows drones 1–3 STABILIZE disarmed, top bar "connected", no console errors.
- [ ] **Step 2:** click drone 2 → detail shows sysid 2, battery, GPS, link numbers, attitude near level.
- [ ] **Step 3 (Review Focus 2):** stop the bridge → "reconnecting in 1 s… 2 s… 5 s"; start it → "connected" on its own; stream gaps don't go negative.
- [ ] **Step 4:** stop the fleet → arrows grey, hb age climbing in detail; start → green again.

### Task 6: Reading round (user)

- [ ] **Step 1:** before the run in Task 5 Step 3, the user predicts what the page shows.
- [ ] **Step 2:** Claude seeds one visual bug (not committed), the user finds and explains it, Claude reverts it.
- [ ] **Step 3:** the user explains: why each new file exists and which part it is; `LiveSource` reconnect; `reduce`; `horizonTransform`. Send `[HANDS-ON-DONE]` to LEARNING.

### Task 7: Final review and commit

- [ ] **Step 1:** fresh reviewer (opus, effort high) on the whole lesson; fix Critical/Important test-first.
- [ ] **Step 2: Commit** (after user approval): `feat(web): live fleet dashboard with map, fleet list and attitude` — root workspace files, `packages/core/`, `web/`, `tools/ws-client/` changes, `.claude/launch.json`, this plan.
