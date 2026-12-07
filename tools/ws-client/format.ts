// Turns bridge messages into one printable line each.
import type { CommandResult, DroneEvent, RouteMsg, Snapshot } from "@skylink/core";

const DASH = "–";

function num(value: number | null, digits: number, unit = ""): string {
  return value === null ? DASH : `${value.toFixed(digits)}${unit}`;
}

function clock(ts: number): string {
  return new Date(ts).toISOString().slice(11, 23); // "HH:MM:SS.mmm" (UTC)
}

export function snapshotLine(s: Snapshot): string {
  const link = s.link.connected
    ? `loss ${num(s.link.loss_percent, 1, "%")}`
    : `NO LINK (${s.link.status})`;
  return [
    clock(s.ts),
    `drone ${s.drone_id}`,
    `#${s.seq}`,
    s.status.mode ?? DASH,
    s.status.armed === null ? DASH : s.status.armed ? "ARMED" : "disarmed",
    `alt ${num(s.position.alt_m, 1, "m")}`,
    `bat ${num(s.battery.pct, 0, "%")}`,
    `gps ${s.gps.fix ?? DASH}`,
    link,
    `hb ${num(s.link.heartbeat_age_s, 1, "s")}`,
  ].join(" | ");
}

export function eventLine(e: DroneEvent): string {
  return `${clock(e.ts)} | drone ${e.drone_id} | ${e.severity.toUpperCase()} ${e.kind}: ${e.text}`;
}

export function commandResultLine(r: CommandResult): string {
  const text = r.text ? ` (${r.text})` : "";
  return `>>> drone ${r.drone_id ?? DASH} ${r.action || DASH}: ${r.result.toUpperCase()}${text}  [${r.request_id}]`;
}

export function routeLine(m: RouteMsg): string {
  return m.waypoints === null
    ? `drone ${m.drone_id} route: unknown (last upload failed)`
    : `drone ${m.drone_id} route: ${m.waypoints.length} points`;
}
