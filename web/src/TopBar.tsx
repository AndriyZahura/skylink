import { useFleet } from "./store.ts";

export function TopBar() {
  const connection = useFleet((s) => s.connection);
  const retryInMs = useFleet((s) => s.retryInMs);
  const count = useFleet((s) => Object.keys(s.drones).length);

  const status =
    connection === "open" ? "connected"
    : connection === "connecting" ? "connecting…"
    : `bridge offline, retrying in ${(retryInMs ?? 0) / 1000} s…`;

  return (
    <header className="topbar">
      <strong>skylink</strong>
      <span className="badge">LIVE</span>
      <span>{count} drones</span>
      <span className={`conn conn-${connection}`}>{status}</span>
    </header>
  );
}
