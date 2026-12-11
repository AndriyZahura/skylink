import { streamLossPercent } from "@skylink/core";
import { AttitudeIndicator } from "./AttitudeIndicator.tsx";
import { BadLink } from "./BadLink.tsx";
import { CommandBar } from "./CommandBar.tsx";
import { DASH, fmt, positionText } from "./format.ts";
import { REPLAY } from "./mode.ts";
import { PlayerBar } from "./PlayerBar.tsx";
import { RouteEditor } from "./RouteEditor.tsx";
import { linkStatus, useFleet } from "./store.ts";

export function DetailPanel() {
  const view = useFleet((s) => (s.selectedId === null ? undefined : s.drones[s.selectedId]));
  const connection = useFleet((s) => s.connection);
  const now = useFleet((s) => s.now);
  if (!view) {
    const hint = REPLAY ? "Click a drone in the list or on the map, then press Play." : "Click a drone in the list or on the map.";
    return <section className="detail hint">{hint}</section>;
  }

  const { snap: s, missed } = view;
  const link = linkStatus(connection, view, now);
  const linkText =
    link === "unknown" ? "unknown (no fresh data: showing last known values)"
    : link === "ok" ? `ok · loss ${fmt(s.link.loss_percent, 1, "%")}`
    : `NO LINK (${s.link.status})`;
  const rows: [string, string][] = [
    ["Drone", `${s.drone_id} (${s.status.vehicle_type ?? DASH})`],
    ["Mode", s.status.mode ?? DASH],
    ["Armed", s.status.armed === null ? DASH : s.status.armed ? "YES" : "no"],
    ["State", s.status.system_status ?? DASH],
    ["Position", positionText(s.position)],
    ["Altitude", fmt(s.position.alt_m, 1, " m")],
    ["Heading", fmt(s.position.heading_deg, 0, "°")],
    ["Speed", `${fmt(s.position.groundspeed_ms, 1, " m/s")}, climb ${fmt(s.position.climb_ms, 1, " m/s")}`],
    ["Battery", `${fmt(s.battery.pct, 0, "%")} · ${fmt(s.battery.volts, 2, " V")}`],
    ["GPS", `${s.gps.fix ?? DASH} · ${s.gps.sats ?? DASH} sats`],
    ["Link", linkText],
    // Frozen while we hear nothing, so it would lie: hide it.
    ["Heartbeat age", link === "unknown" ? DASH : fmt(s.link.heartbeat_age_s, 1, " s")],
    ["Page loss (5 s)", `${fmt(streamLossPercent(view.gaps, now), 1, "%")} · ${missed} missed in all`],
  ];

  return (
    <section className="detail">
      <div className="detail-main">
        <dl>
          {rows.map(([k, v]) => (
            <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
          ))}
        </dl>
        {REPLAY ? (
          <>
            <PlayerBar droneId={s.drone_id} />
            <RouteEditor snap={s} linkOk={false} />
          </>
        ) : (
          <CommandBar snap={s} linkOk={link === "ok"} />
        )}
        <BadLink snap={s} />
      </div>
      <AttitudeIndicator roll={s.attitude.roll_deg} pitch={s.attitude.pitch_deg} />
    </section>
  );
}
