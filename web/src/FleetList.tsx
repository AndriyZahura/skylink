import { DASH, fmt } from "./format.ts";
import { linkStatus, useFleet } from "./store.ts";

const LINK_TEXT = { ok: "ok", lost: "NO LINK", unknown: "unknown" } as const;

export function FleetList() {
  const drones = useFleet((s) => s.drones);
  const selectedId = useFleet((s) => s.selectedId);
  const dispatch = useFleet((s) => s.dispatch);
  const connection = useFleet((s) => s.connection);
  const now = useFleet((s) => s.now);

  return (
      <aside className="fleet">
        <table>
          <thead>
            <tr><th>ID</th><th>Mode</th><th>Armed</th><th>Bat</th><th>Link</th></tr>
          </thead>
          <tbody>
            {Object.values(drones).map((view) => {
              const { snap } = view;
              const link = linkStatus(connection, view, now);
            return (
              <tr
                key={snap.drone_id}
                className={snap.drone_id === selectedId ? "selected" : ""}
                onClick={() => dispatch({ kind: "select", droneId: snap.drone_id })}
              >
                <td>{snap.drone_id}</td>
                <td>{snap.status.mode ?? DASH}</td>
                <td>{snap.status.armed === null ? DASH : snap.status.armed ? "YES" : "no"}</td>
                <td>{fmt(snap.battery.pct, 0, "%")}</td>
                <td className={link}>{LINK_TEXT[link]}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {Object.keys(drones).length === 0 && <p className="hint">waiting for drones…</p>}
    </aside>
  );
}
