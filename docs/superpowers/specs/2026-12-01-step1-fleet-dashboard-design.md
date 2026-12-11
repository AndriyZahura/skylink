# Step 1 design: drone fleet dashboard

Status: approved by the user, 2026-12-01.
Marks: **(you)** = the user decided it. **(Claude's call)** = proposal the user can change.

## 1. Why

skylink is a public portfolio project for moving from React Native into
Ukrainian defense tech.

Goal sentence (you): *skylink shows that I can handle several drones on routes
I define, work with both software and hardware, and understand the basic
minimum to enter the miltech market. A team would trust me to do any task,
once I learn the context.* (Second half to be made more concrete for the README.)

Step 1 proves the software half: real autopilot data, several drones at once,
routes from the map or from files, alerts when things go wrong, and a public
demo anyone can open.

## 2. Goals

1. Several simulated drones (3 by default, up to 5) fly at once. Each one flies
   its own route.
2. A web dashboard shows all of them on a map, live.
3. The operator makes routes in two ways (you):
   - draws them on the map (click to add, drag to move, delete, altitude per waypoint);
   - imports them from a file, and exports them to a file.
4. Route file formats (Claude's call, approved by you in chat):
   - QGroundControl `.plan` (JSON): import and export;
   - Mission Planner `.waypoints` (text, `QGC WPL 110`): import and export;
   - KML: import only (it holds a line, not drone commands; we turn it into
     waypoints the operator then gives heights).
   - Heights on import (you, 2026-12-08): a point whose height is above sea level
     or above terrain, or has no height (KML has no "above home" mode), comes in
     with an empty height box. The usual "height must be 2-120 m" rule blocks
     Upload until the operator types a height above home. No conversion: the page
     doesn't know home's sea-level height, and a wrong home would move every point
     without a warning. Conversion is in section 12.
5. Per drone: start, pause, resume, stop (you). Plus arm/takeoff/land as needed.
6. Alerts (you approved):
   - link lost: no data for 3 s;
   - link degraded: over 10 % of packets lost over 5 s;
   - battery low under 30 %, critical under 15 %;
   - GPS fix lost;
   - each alert shows as a toast plus a list entry; the operator acknowledges it.
   - one alert per condition: it can fire again only after the condition has been
     clear for 5 s (you, 2026-12-09), so a battery bouncing around 30 % doesn't spam.
7. An event stream window: every event from every drone, newest first
   (waypoint reached, mode change, autopilot text, command result, alerts).
8. Vehicle detail: attitude indicator (artificial horizon), altitude, speed,
   battery, GPS, mode, link quality, current waypoint.
9. A "bad link" switch that makes data go missing and raises alerts, in both
   modes (you).
10. Two demo modes (you):
    - **Public page** on GitHub Pages: anyone can open it alone, nothing runs on
      your machine. Plays recorded real flights.
    - **Live mode**: only when you present (on a call). Real SITL drones in
      Docker on your Mac; routes drawn or imported, then started.

## 3. Non-goals (Step 1)

- No real drones or real radios.
- No offline maps (you: online maps only, as a trade-off). Listed as a known gap.
- No 3D simulation (Gazebo), no PX4 (could come later).
- No tablet app in Step 1. A fleet screen goes into the Step 2 React Native
  app, demoed on your Samsung Galaxy Tab A7 (Android 12) (you).
- No automatic route planning. Routes are always made by the operator.
- No login, no internet-facing live server (you: a public live link would
  "expose my network" and need to "run 24/7").

## 4. Anti-goals (failure even if it works)

- Anything that looks like targeting or weapons. Routes are survey / patrol
  waypoints. README wording: "a route file from another team or tool".
- Real military data or real locations of interest. The sim home is a known
  simulator field.
- Code you can't explain. Interview-critical parts are written by you (section 9).
- A public page that needs a running server.

## 5. Constraints

- Budget: about 16 hours of your active time for Step 1. It's a target, not a
  cap: we don't cut what shows in the demo (you).
- Pace over budget (you, 2026-12-07): "We keep the pace as is. It's ok to take more
  time, as long as I understand and learn." No cuts to meet the 40 h project
  budget. Each lesson stays at 1.5–2 h at most (a slice that grows is flagged
  before building). Retros are never cut: they are the main check before an
  interview.
- Mac, Apple Silicon, Docker. Everything runs locally.
- GitHub Pages is static: no server, so the public page only uses browser code
  and files.
- Work runs in small lessons (about 1–2 h each); the next lesson starts only
  after both the build and the learning part close.

## 6. Approaches considered

- **A. Own Python bridge sends clean JSON (picked, you).** Drone → MAVLink →
  Python bridge → JSON over WebSocket → web dashboard (and later the tablet).
  Why (you): it's closest to the field. Field ground stations are standalone
  setups on rugged laptops or tablets, so ours runs fully on one local machine,
  and the tablet joins over local Wi-Fi.
- B. Raw MAVLink to the browser through a ready-made relay, decoded in
  TypeScript. Fewer parts, but the browser and tablet do everything, and the
  Python bridge (the interview material) disappears.
- C. Build on an existing ground station (MAVProxy / QGroundControl) and add our
  screens. Cheapest, but proves little.

Bridge language: **Python + pymavlink** (you: "more sustainable and popular").
pymavlink is the reference MAVLink library.

## 7. Architecture (written by you)

> Hands-on: you write this section in your own words. For each box, one or two
> lines: what it does, and why it is there.
>
> 1. Simulator (ArduPilot SITL in Docker): each instance runs the real ArduPilot autopilot code with fake physics, so it behaves and talks like a real drone. It's here because we want to demonstrate routing on multiple devices, while we are limited by just one real ESP32. 
> 2. MAVLink link (simulator ↔ bridge): this is a protocol used to pass info to and from the simulator. Without it, we won't be able to hear from/control it.  
> 3. Bridge (Python): This is used to transform the data from MAVLink (TCP) to JSON over WebSocket and the other way. A browser can only open HTTP/WebSocket connections, not raw TCP, so something has to sit in between. It's also the one place for link quality, recording and the bad-link switch. 
> 4. WebSocket + JSON (bridge ↔ dashboard): this is used to transfer data to our dashboard in real time by streams/events. 
> 5. Dashboard (React + TS): This is used so a person could send events/get data to and from a drone. Also, to see alerts and work with routing
> 6. Recording and the public page: This is used to demonstrate the project to a third party. We use that to avoid exposing the tunnel to bad actors, as well as to avoid the need to run the system on a local machine 24/7
> Ability to define routes and work with real hardware - it's present in live mode only. 
>
> (Lines 1 and 3 were completed by Claude from your answers in chat; you approved.)

## 8. How it works

### 8.1 Simulator
- ArduPilot SITL (Copter, latest stable tag), built for arm64 in a Docker image.
  The copter binary only, no MAVProxy in the loop.
- One container runs N copters. Copter i gets its own system id (`sysid = i+1`)
  and its own TCP port (`5760 + 10*i`), published to the Mac.
- Home: CMAC test field, Canberra, Australia, the ArduPilot default (Claude's
  call). Homes 30–50 m apart.

### 8.2 Bridge (Python)
- One MAVLink connection per drone. Reconnects on its own.
- Sends a ground-station HEARTBEAT once a second, and asks each drone for the
  message rates we need (position 5 Hz, battery 1 Hz, …).
- Reads: HEARTBEAT, SYS_STATUS, GPS_RAW_INT, ATTITUDE, GLOBAL_POSITION_INT,
  MISSION_CURRENT, MISSION_ITEM_REACHED, VFR_HUD, COMMAND_ACK, STATUSTEXT.
- Keeps state per drone and sends the browser a **snapshot** per drone, up to
  5 Hz, plus **events**. The browser never sees raw MAVLink.
- Link quality from MAVLink itself (SITL has no radio, so no RSSI): packet loss
  from sequence-number gaps over the last 5 s, and time since the last HEARTBEAT.
- Commands from the browser:
  - start = upload route if needed, arm, take off, switch to AUTO;
  - pause = switch to GUIDED (hold position and height). Was LOITER until 2026-12-07: the
    Lesson 7 live check showed LOITER takes its height from the pilot's throttle stick, and
    with no radio (our sim, or a drone flown only from the screen) the drone sinks and lands.
    You chose GUIDED (2026-12-07: "we don't want to fly nowhere while we upload"); in GUIDED
    the ground station steers, and a pilot can still take over with the radio's mode switch;
  - resume = switch back to AUTO (continues from the current waypoint);
  - stop = RTL (return home and land);
  - also: land, arm/disarm.
  - Lesson 6 builds arm, disarm, take off (10 m), hold, return home, land; start and
    resume need a route and move to Lesson 7 (you, 2026-12-03). Lesson 7 builds them
    with the upload handshake and a fixed demo route; the editor is Lesson 8.
  - Start with no route on the drone is refused, never uploaded for you (you, 2026-12-07:
    "We should not even allow start unless we know what to start"). The page disables
    Start and says why; the bridge refuses it for every client too.
- The drone is the source of truth (you, 2026-12-03: "we should always first hear what
  the drone has to tell us"). Which buttons are enabled follows the drone's own landed
  state (EXTENDED_SYS_STATE: ON_GROUND / TAKEOFF / IN_AIR / LANDING), never our guess
  from altitude. Not heard yet = no buttons. Mapping (Claude's call): on the ground,
  disarmed → arm; on the ground, armed → disarm, take off; any other state → hold,
  return home, land. ArduPilot still checks every command and may refuse it.
- Arm = switch to GUIDED, then arm (you, 2026-12-03): after RTL or LAND the drone sits
  in a mode ArduPilot won't arm in. Two-step commands (arm, take off) are not undone
  when a later step fails; the answer names the step instead (you: "The operator needs
  to know what's happening"; common ground-station practice).
- The bridge checks too, for every client, not only our screens (you, 2026-12-03:
  "We need to think about other clients as well"): arm and take off only when the
  drone says ON_GROUND, so no client can switch a flying drone to GUIDED by accident.
- Route upload: the MAVLink mission handshake (MISSION_COUNT → MISSION_REQUEST_INT
  → MISSION_ITEM_INT … → MISSION_ACK). Altitudes are relative to home.
- Chaos (you: keep, small): on command, drop a % of MAVLink packets for one drone,
  or cut it for N seconds. Packets are dropped before counting, so the link
  quality math sees the loss for real.
- Recorder: writes every message sent to the browser into a `.jsonl` file
  (one line per message, with a timestamp), plus a raw `.tlog` (standard MAVLink
  log that QGroundControl and Mission Planner open).

### 8.3 Bridge ↔ browser protocol (JSON over WebSocket)
- Bridge → browser: `snapshot` (per drone), `event`, `route` (per drone).
- Browser → bridge: `command`, `upload_route`, `chaos`.
- Every snapshot carries the drone id, a timestamp and a running sequence number,
  so the browser can also see its own missing messages (used by the bad-link
  switch on the public page). (Claude's call.)
- Exact shapes: `docs/protocol.md` (Lesson 4). You designed the snapshot: one
  message per drone, fields grouped, names translated to strings in the bridge
  (so a PX4 switch changes only the bridge), MAV_STATE included. `drone_id` is
  the sysid (you: "one single id is simpler"). `seq` counts per drone (Claude's call).
- Route ownership (Claude's call): the bridge keeps the last route uploaded to
  each drone and sends it as a `route` message when a client connects and when it
  changes. So a page reload or a second screen (the Step 2 tablet) sees routes
  already flying. Reading the mission back from the drone (MISSION_REQUEST_LIST)
  is a stretch goal.
- Several clients (Claude's call): any connected client may send commands; the
  last command wins, and every command shows in the event stream with its source.

### 8.3a Link quality: two layers (Claude's call)
- **Drone → bridge (MAVLink layer), in Python:** packet loss from MAVLink
  sequence gaps over 5 s, and heartbeat age. Every snapshot carries both numbers.
  When chaos cuts a drone, the bridge keeps sending snapshots with the last known
  position and a growing heartbeat age, so the operator still sees where the
  drone was last (like a real ground station).
- **Bridge → browser (stream layer), in TypeScript:** loss from snapshot
  sequence gaps, and time since the last snapshot. Small and simple.
- **Alert rules use the worse of the two layers:** link lost = heartbeat age or
  snapshot age over 3 s; degraded = either loss over 10 %.
- Live mode: chaos breaks the MAVLink layer, the bridge numbers show it. Public
  page: the bad-link switch breaks the stream layer, the browser numbers show it.
  Same alert code in both modes.
- Drone kind field: `copter` now; `sensor` reserved for the Step 2 ESP32
  (shown on the map, no controls).

### 8.4 Dashboard (React + TypeScript)
- Vite, React, TypeScript, Zustand for state, MapLibre GL with OpenFreeMap
  tiles (online, no API key) (Claude's call).
- One page: top bar (LIVE / PUBLIC mode, drone count, alert count), fleet list
  on the left, map in the middle, detail + event stream at the bottom.
- Map: drones as arrows turned by heading, colored by state, short trail; routes
  as lines with numbered waypoints; current waypoint highlighted.
- Route editor: pick a drone, click to add waypoints, drag to move, delete, set
  altitude per waypoint, upload, start.
- Route changes (you): only while the drone is paused (Hold = GUIDED in the air) or on the ground.
  Pause → edit → upload → resume; the drone flies the new route from its first
  waypoint. No edits while it flies in AUTO.
- Far-away imports (you: always warn): if an imported route is far from the
  chosen drone's home (over 5 km, Claude's call on the number), the page shows a
  warning and offers "move next to this drone's home" (same shape, shifted).
  The operator can also cancel the import.
- Route files are read and written **in the browser** (Claude's call, explained
  in chat): it works on the public page too, and the bridge only ever receives
  one clean route format.
- Alert rules, route file parsers and the replay clock live in a plain
  TypeScript `core` package with no React, so the Step 2 React Native app can
  reuse them. (Claude's call.)
- Data comes through one interface, `TelemetrySource`: `LiveSource` (WebSocket)
  or `ReplaySource` (recorded file). The rest of the app can't tell them apart.

### 8.5 Public page (recorded real flights, you: "it shows real data")
- We fly real SITL drones once, live, and record them: one recording per
  (drone, route) pair.
- The page lists the recorded routes. The visitor picks one for a drone and
  uses start / pause / resume / stop. Each drone plays its recording on its own
  clock, so drones can be at different points. (Claude's call on how per-drone
  controls map onto recordings.)
- The bad-link switch drops messages inside the page, so the real alert code
  fires.
- Lesson 12 (you, 2026-12-11, "approved" on Claude's picks): 4 drones, one fixed
  recording each (two clips were flown by drone 3, so the replay gives every clip its
  own drone number); each drone has its own Play / Pause / Stop and time. Visitors
  can't swap clips between drones (simpler than the per-drone picker above; fits today).
  The replay clock is written by Claude, not by hand (§9), read by you. Repo
  `AndriyZahura/skylink` (your personal account, 2026-12-11), public, created only on your word; commit history rewritten
  to the GitHub no-reply address before the first push; a minimal README goes out with
  the deploy, the full README v1 still waits for Retro 2.
- Route import/export works here too: an imported route shows on the map, but
  can't be flown (no simulator). The page says so, with a link to how to run it live.
- Later (Step 2): the ESP32 appears as one more drone from a recording of your
  real device. Visitors can't control it.

### 8.6 Demo recordings (Claude's call, you can change)
- 3–4 survey/patrol routes: a grid survey, a perimeter patrol, a point-to-point
  run, one with a low battery that triggers a return home.
- A script flies them against SITL and saves the files into the web app.
- Cutting (you, 2026-12-11: "A"): the bridge writes everything it sends into one
  `.jsonl` per run (plus one `.tlog` per copter); a separate script cuts that into one
  file per (drone, flight), take-off to landing. The recorder stays "write what you
  send", the cut is a plain tested function, and any live demo can be recorded.
- Low-battery flight (you, 2026-12-11: "include now"): one copter starts with a tiny
  battery (its start-up settings only, no code), so the autopilot itself flies home.
- Claude's calls: times are monotonic seconds since the run started (wall time once, in
  the header); routes are flown in real time (sim speed-up would speed up the replay
  too); clips go to `web/public/recordings/` with an `index.json`, tlogs to `demo/tlog/`.

## 9. Who writes what

- **You, by hand:** the architecture section (7); link quality math; route
  upload handshake; replay clock. The learning session may add more.
- **Claude:** Dockerfile and fleet script, scaffolding, glue, CSS/map styling, CI.
- Each lesson's hands-on piece is agreed on the lesson card.

## 10. Testing

- Python (pytest): link quality math; route upload handshake against a fake drone;
  snapshot building from MAVLink messages.
- TypeScript (Vitest): route file parsers (import → export → import gives the
  same route); alert rules; replay clock (pause, seek, per-drone).
- End to end, by hand in live mode: fly 3 drones, stop one container, see
  "link lost" within 3 s.

## 11. Lessons (build order, about 1–2 h each)

1. This spec (now).
2. SITL fleet: 3 copters in Docker, a small script prints their HEARTBEATs.
3. Bridge: connections, per-drone state, link quality.
4. Bridge: WebSocket + protocol; a test client prints live snapshots.
5. Dashboard: map, fleet list, vehicle detail with attitude.
6. Commands: start / pause / resume / stop / land from the browser.
   - **Retro 1 (gate, you):** 42 questions (7 from each of Lessons 1–6), run by
     the learning session. Lesson 7 starts only after it is passed. A miss means a
     re-teach and re-test of only the weak topics. About 1.5 h.
7. Upload handshake + start / resume + the route drawn on the map (one fixed demo
   patrol, no editor yet).
8. Route editor (click to add, drag, delete, altitude per waypoint, upload). If the
   slice won't fit in 1.5–2 h, drag and per-waypoint altitude move out first (to a
   later lesson, not dropped for budget; see section 5).
   - Split (you, 2026-12-04: "Yes, let's go A"): the full Lesson 7 was about 3–4 h of
     reading, over the 1–2 h lesson size. Costs one more lesson + exam (about 1.5 h).
9. Route files: `.plan`, `.waypoints`, KML.
10. Alerts, event stream, chaos / bad-link switch.
    - One lesson, not split (you, 2026-12-09), though it is about 3–4 h. The chaos code
      is written by Claude and read by you (you, same day).
11. Recorder + demo flights.
12. Public page (ReplaySource) + GitHub Pages deploy. The public GitHub repo is
    created only when you ask; until then everything stays local, and the deploy
    workflow is written and checked here first.
13. README v1 with architecture diagram.
    - You, 2026-12-11: written and pushed TODAY, before Retro 2 (the demo goes out on Friday;
      Retro 2 at the weekend, still 42 questions). The README is about the project only: no
      "What I learned" (told in interviews), no personal goal sentence, no mention of AI.
    - **Retro 2 (gate, you):** 42 questions on Lessons 7–13, run by the learning
      session. The README is not released until it is passed. Same re-teach rule.
      Same size and format as Retro 1 (about 6 questions per lesson), about 3 h
      (you, 2026-12-07).

Lesson flow from Lesson 10 on (you, 2026-12-09: "first a card, then you build, then you
ask. I want to save time, so while you're building, I can learn"): the lesson card carries a
short teach block (what we do, why, why this way and not another, with a developer analogy);
you learn from it while Claude builds; questions and predictions come after the build. The
learning session had proposed explain-first because build-first gave first-try exam scores
of 5.3 (Lesson 8) and 3.9 (Lesson 9); you chose build-first to save time.

Each lesson ends with a 10-question exam in the learning session (weighted to weak
zones, including repo-map and code-reading questions), about 30–40 min.

Estimate: about 28–30 h of your time (lessons 19–21 h + 12 lesson exams ≈ 6 h +
two retros about 6 h; the Lesson 7/8 split added about 1.5 h): about 31–33 h. Above
the 16 h target, by your choice (section 5). Logged so far: 15 h (2026-12-07).

## 12. Known gaps (for "what I'd add next")

- A drone that never connected is not shown at all (`drone_id` = sysid, which is
  unknown until its first message). Fix: a bridge-side link id per configured drone.
- Offline maps (the field has no internet).
- Real link metrics (RSSI) need a real radio; SITL has none.
- No encryption or MAVLink signing; live mode is local network only.
- Route files with sea-level heights: convert them with the drone's home height
  (the bridge would have to send home's sea-level height). Today they come in empty.
- Altitude from the Step 2 ESP32: GPS altitude is too noisy to see a 1 m lift;
  Step 2 likely needs a barometer (BMP280, ~$3).

## 13. Left to the builder

- Exact message rates, colors, layout sizes.
- How the bridge adds the takeoff item and home to a mission. (`.plan` frames:
  decided in section 2, item 4: only "above home" heights are kept.)
- How SITL is made to run low on battery for the demo.
- Repo folder layout (`sim/`, `bridge/`, `web/`, `packages/core/`, `tools/`).
