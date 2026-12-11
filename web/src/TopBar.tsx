import { REPLAY } from "./mode.ts";
import { useFleet } from "./store.ts";

export function TopBar() {
  const connection = useFleet((s) => s.connection);
  const retryInMs = useFleet((s) => s.retryInMs);
  const count = useFleet((s) => Object.keys(s.drones).length);
  // Select the list itself and filter here: a selector that builds a new array every time
  // looks like a change on every read, and React renders forever.
  const alerts = useFleet((s) => s.alerts);
  const open = alerts.filter((a) => !a.cleared);
  const critical = open.some((a) => a.severity === "critical");

  const status =
    REPLAY ? (connection === "open" ? "recorded flights, no bridge" : "loading recordings…")
    : connection === "open" ? "connected"
    : connection === "connecting" ? "connecting…"
    : `bridge offline, retrying in ${(retryInMs ?? 0) / 1000} s…`;

  return (
    <header className="topbar">
      <strong>skylink</strong>
      <span className={REPLAY ? "badge replay" : "badge"}>{REPLAY ? "REPLAY" : "LIVE"}</span>
      <span>{count} drones</span>
      <span className={open.length === 0 ? "alert-count" : critical ? "alert-count critical" : "alert-count warning"}>
        {open.length} alerts
      </span>
      <span className={`conn conn-${connection}`}>{status}</span>
    </header>
  );
}
