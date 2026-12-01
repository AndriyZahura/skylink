# Lesson 2: SITL fleet Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One command starts 3 simulated ArduPilot copters in Docker, and the user's own Python script prints each copter's HEARTBEAT.

**Architecture:** A Docker image builds the ArduPilot Copter SITL binary for arm64. A fleet script inside the container starts one SITL process per copter, each with its own system id, working folder and TCP port, published to the Mac. A small pymavlink script on the Mac connects to each port and prints what the HEARTBEATs say.

**Tech Stack:** Docker + Compose, Ubuntu 22.04 (arm64), ArduPilot `Copter-4.7.3`, Python 3.12 via `uv`, `pymavlink`.

**Spec:** `docs/superpowers/specs/2026-12-01-step1-fleet-dashboard-design.md` (section 8.1)

## Global Constraints

- ArduPilot tag pinned: `Copter-4.7.3` (latest stable on 2026-12-01). Copter binary only, no MAVProxy.
- Copter i (0-based): `--instance i`, `--sysid i+1`, TCP port `5760 + 10*i` → 5760, 5770, 5780.
- Home: CMAC, `-35.363261,149.165230,584,353`. Homes 30–50 m apart (shift latitude by ~0.0004 per copter).
- Fleet size from env `FLEET_SIZE`, default 3, max 5.
- Hands-on: `tools/heartbeats.py` is written by the user, not by Claude. Claude may only give hints on request (hint ladder).
- Disk: about 30 GB free on the Mac; the image must stay under ~5 GB (shallow clone, no full prereqs script).

## Review Focus

1. SITL blocks at startup until a client connects to its TCP port. The fleet must start all copters without anyone connected, and a later client must still connect.
2. Two SITL processes in the same folder overwrite each other's `eeprom.bin` (saved parameters). Each copter needs its own folder.
3. Ports must be reachable from the Mac, not only inside the container (SITL listening on 127.0.0.1 inside Docker would look fine from inside and fail from outside).
4. Stopping the stack (`Ctrl-C` / `docker compose down`) must stop all SITL processes, not leave zombies.
5. A copter that crashes must show up in the logs, not disappear silently.

---

### Task 1: SITL Docker image

**Files:**
- Create: `sim/Dockerfile`
- Create: `sim/.dockerignore`

**Interfaces:**
- Produces: image `skylink-sitl` with `/ardupilot/build/sitl/bin/arducopter` and `/ardupilot/Tools/autotest/default_params/copter.parm`.

- [ ] **Step 1: Write the Dockerfile.** Base `ubuntu:22.04`. Install only what the SITL build needs (git, g++, make, python3, python3-pip, python3-dev, and the Python build modules waf asks for: `empy==3.3.4`, `future`, `pexpect`, `dronecan`, `lxml`). Shallow-clone tag `Copter-4.7.3` with submodules (`--recurse-submodules --shallow-submodules --depth 1`). Run `./waf configure --board sitl && ./waf copter`. Delete what the runtime doesn't need only if the image is over 5 GB.
- [ ] **Step 2: Build it.**
  Run: `docker build -t skylink-sitl sim/` (10–20 min first time, in the background).
  Expected: build succeeds. If waf asks for a missing Python module, add it and rebuild.
- [ ] **Step 3: Check the binary runs.**
  Run: `docker run --rm skylink-sitl /ardupilot/build/sitl/bin/arducopter --help`
  Expected: usage text listing `--instance`, `--sysid`, `--home`, `--model`, `--defaults`.

### Task 2: Fleet runner

**Files:**
- Create: `sim/run-fleet.sh` (copied into the image)
- Create: `sim/docker-compose.yml`
- Modify: `sim/Dockerfile` (copy the script, set it as the command)

**Interfaces:**
- Consumes: the image from Task 1.
- Produces: `docker compose -f sim/docker-compose.yml up` → copters on Mac ports 5760, 5770, 5780 speaking MAVLink 2 over TCP, sysids 1–3.

- [ ] **Step 1: Write `run-fleet.sh`.** For i in 0..FLEET_SIZE-1: make `/sim/copter-$i`, `cd` there, start `arducopter --model + --speedup 1 --instance $i --sysid $((i+1)) --home <CMAC shifted> --defaults /ardupilot/Tools/autotest/default_params/copter.parm` in the background, with its output prefixed `[copter-$i]`. `trap` SIGTERM/SIGINT to kill all children; `wait -n` so one crash stops the container with a clear message (Review Focus 4, 5).
- [ ] **Step 2: Write `docker-compose.yml`.** Service `sitl`, image `skylink-sitl`, build `./`, env `FLEET_SIZE=3`, ports `5760:5760`, `5770:5770`, `5780:5780` (add 5790, 5800 commented for 5 copters). `init: true` so signals reach the script.
- [ ] **Step 3: Start the fleet.**
  Run: `docker compose -f sim/docker-compose.yml up --build`
  Expected: three `[copter-N]` log prefixes; no crash. If SITL waits for a connection on serial0, check the instance still listens (next step) — that's expected and fine.
- [ ] **Step 4: Check every port from the Mac (Review Focus 1, 3).**
  Run: `for p in 5760 5770 5780; do printf "$p: "; nc -w 3 localhost $p | head -c 1 | xxd -p; done`
  Expected: each port prints `fd` (the MAVLink 2 start byte).
- [ ] **Step 5: Check separate parameter files (Review Focus 2).**
  Run: `docker compose -f sim/docker-compose.yml exec sitl ls /sim/copter-0 /sim/copter-1 /sim/copter-2`
  Expected: each folder has its own `eeprom.bin`.
- [ ] **Step 6: Check clean stop (Review Focus 4).**
  Run: `docker compose -f sim/docker-compose.yml down` then `docker ps`
  Expected: no `sitl` container left; it stops within a few seconds.
- [ ] **Step 7: Commit** (only after the user approves the commit).
  `git add sim/` — message: `feat(sim): ArduPilot SITL fleet in Docker`

### Task 3 (HANDS-ON, user): HEARTBEAT printer

**Files:**
- Create: `tools/heartbeats.py` — written by the user.

**Interfaces:**
- Consumes: ports 5760/5770/5780 from Task 2.
- Produces: nothing used later (the bridge in Lesson 3 replaces it).

- [ ] **Step 1: Predict.** Before running anything, the user writes down which fields they expect in a HEARTBEAT, and which of them say "armed" and "flight mode".
- [ ] **Step 2: User writes the script.** Run with `uv run --with pymavlink tools/heartbeats.py`. It connects to the 3 ports, waits for HEARTBEATs, and prints one line per HEARTBEAT: system id, vehicle type, flight mode name, armed yes/no.
- [ ] **Step 3: Verify.**
  Expected: lines from 3 different system ids (1, 2, 3), each about once per second, mode `STABILIZE`, armed `no`.
- [ ] **Step 4: Compare** the output with the prediction from Step 1. Send `[HANDS-ON-DONE]` to LEARNING.
- [ ] **Step 5: Commit** (only after the user approves the commit). `git add tools/heartbeats.py` — message: `feat(tools): heartbeat printer for the SITL fleet`
