// Lesson 10: alerts (toasts + list) and the event stream. Alerts come from the page's own rules
// (core/alerts.ts, run on every tick in the store); events come from the bridge.
import { useFleet, type EventView } from "./store.ts";

const ack = (id: string) => useFleet.getState().dispatch({ kind: "ack", id });
const MAX_TOASTS = 3;

/** Top right over the map: alerts nobody has acknowledged yet, newest first. */
export function Toasts() {
  const alerts = useFleet((s) => s.alerts);
  const open = alerts.filter((a) => !a.acked).reverse();
  if (open.length === 0) return null;
  return (
    <div className="toasts" role="alert">
      {open.slice(0, MAX_TOASTS).map((a) => (
        <div key={a.id} className={`toast ${a.severity}`}>
          <span>Drone {a.drone_id}: {a.text}{a.cleared ? " (over now)" : ""}</span>
          <button onClick={() => ack(a.id)}>Ack</button>
        </div>
      ))}
      {open.length > MAX_TOASTS && <div className="toast more">and {open.length - MAX_TOASTS} more in the list</div>}
    </div>
  );
}

/** Right column: the alert list, then every event from every drone. */
export function SidePanel() {
  const alerts = useFleet((s) => s.alerts);
  const events = useFleet((s) => s.events);
  return (
    <aside className="side">
      <h3>Alerts ({alerts.filter((a) => !a.cleared).length} active)</h3>
      {alerts.length === 0 && <div className="hint">No alerts.</div>}
      <ul className="alert-list">
        {[...alerts].reverse().map((a) => (
          <li key={a.id} className={`${a.severity}${a.cleared ? " cleared" : ""}`}>
            <span>Drone {a.drone_id}: {a.text}</span>
            <span className="alert-state">
              {a.cleared ? "over" : "active"}{a.acked ? " · seen" : ""}
            </span>
            {!a.acked && <button onClick={() => ack(a.id)}>Ack</button>}
          </li>
        ))}
      </ul>
      <h3>Event stream</h3>
      {events.length === 0 && <div className="hint">Nothing yet.</div>}
      <ul className="event-list">
        {events.map((e) => <EventLine key={e.key} e={e} />)}
      </ul>
    </aside>
  );
}

function EventLine({ e }: { e: EventView }) {
  const time = e.ts ? new Date(e.ts).toLocaleTimeString([], { hour12: false }) : "--:--:--";
  return (
    <li className={`${e.severity} from-${e.from}`}>
      <span className="event-time">{time}</span> <b>{e.drone_id}</b> {e.text}
    </li>
  );
}
