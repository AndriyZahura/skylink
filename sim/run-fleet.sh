#!/usr/bin/env bash
# Starts FLEET_SIZE ArduPilot SITL copters in this container.
# Copter i (0-based): system id i+1, TCP port 5760 + 10*i, own folder for its eeprom.bin.
set -euo pipefail

FLEET_SIZE="${FLEET_SIZE:-3}"
if ! [[ "$FLEET_SIZE" =~ ^[1-5]$ ]]; then
  echo "[fleet] FLEET_SIZE must be 1..5, got '$FLEET_SIZE'" >&2
  exit 2
fi

ARDUCOPTER="${ARDUCOPTER:-/ardupilot/build/sitl/bin/arducopter}"   # override only for tests
DEFAULTS=/ardupilot/Tools/autotest/default_params/copter.parm
# Lesson 11: LOW_BATTERY_SYSID=<n> gives copter n a tiny battery (low-battery.parm).
LOW_BATTERY_SYSID="${LOW_BATTERY_SYSID:-}"
LOW_BATTERY_PARM=/usr/local/share/skylink/low-battery.parm
# CMAC test field (ArduPilot default sim home): lat, lon, alt (m AMSL), heading (deg).
HOME_LAT=-35.363261
HOME_LON=149.165230
HOME_ALT=584
HOME_HDG=353
LAT_STEP=0.0004   # about 44 m north per copter

pids=()

stop_all() {
  kill "${pids[@]}" 2>/dev/null || true
  wait || true
}
trap 'echo "[fleet] stopping"; stop_all; exit 0' TERM INT

for ((i = 0; i < FLEET_SIZE; i++)); do
  dir="/sim/copter-$i"
  mkdir -p "$dir"
  lat=$(awk -v a="$HOME_LAT" -v s="$LAT_STEP" -v i="$i" 'BEGIN { printf "%.6f", a + s * i }')
  defaults="$DEFAULTS"
  note=""
  if [[ "$LOW_BATTERY_SYSID" == "$((i + 1))" ]]; then
    defaults="$DEFAULTS,$LOW_BATTERY_PARM"
    note=", tiny battery"
  fi
  echo "[fleet] copter-$i: sysid $((i + 1)), tcp $((5760 + 10 * i)), home $lat,$HOME_LON$note"
  cd "$dir"
  "$ARDUCOPTER" --model + --speedup 1 \
    --instance "$i" --sysid "$((i + 1))" \
    --home "$lat,$HOME_LON,$HOME_ALT,$HOME_HDG" \
    --defaults "$defaults" \
    --serial0 tcp:0 \
    > >(sed -u "s/^/[copter-$i] /") 2>&1 &
  pids+=("$!")
done
cd /

# Watch the copters once a second. If any has exited (even during launch), say which
# one and stop the rest: a crash must not go unnoticed. (wait -n misses jobs that
# already died, so we check each pid instead.)
set +e
while true; do
  for i in "${!pids[@]}"; do
    if ! kill -0 "${pids[$i]}" 2>/dev/null; then
      wait "${pids[$i]}"
      code=$?
      echo "[fleet] copter-$i (sysid $((i + 1))) exited with code $code; stopping the fleet" >&2
      stop_all
      exit 1
    fi
  done
  sleep 1 &
  wait $!   # a background sleep keeps Ctrl-C / docker stop instant
done
