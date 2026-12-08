// Route files on the page (Lesson 9). The reading and writing is in @skylink/core
// (routefiles.ts); here we only pick a file, show what the reader said, and download.
// A loaded file only REPLACES THE DRAFT: the drone gets it through Upload, like a drawn route.
import { useState } from "react";
import {
  FAR_IMPORT_M, farthestMeters, hasFix, moveRouteTo, readRouteFile, toPlan, toWaypoints,
  type Snapshot, type Waypoint,
} from "@skylink/core";

type Loaded =
  | { kind: "error"; error: string }
  | { kind: "ok"; name: string; notes: string[]; prev: Waypoint[] };

/** Inside the editing panel. Its state (the notes, Undo) goes away when the panel closes. */
export function LoadRouteFile({ points, frozen, setDraft }: {
  points: Waypoint[]; frozen: boolean; setDraft: (pts: Waypoint[]) => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    input.value = ""; // so picking the same file again fires a change too
    if (!file) return;
    const r = readRouteFile(await file.text());
    if (!r.ok) return setLoaded({ kind: "error", error: `${file.name}: ${r.error}` });
    setLoaded({ kind: "ok", name: file.name, notes: r.notes, prev: points });
    setDraft(r.points);
  }

  return (
    <div className="route-file">
      <label className={frozen ? "file-button disabled" : "file-button"}>
        Load route file…
        <input type="file" accept=".plan,.waypoints,.txt,.kml" disabled={frozen} onChange={onPick} />
      </label>
      {loaded?.kind === "error" && <div className="command-status error">{loaded.error}</div>}
      {loaded?.kind === "ok" && (
        <>
          <div className="command-hint">
            Loaded {loaded.name}. Check the points, then Upload.
            {loaded.notes.map((n) => <div key={n}>{n}</div>)}
          </div>
          <div className="command-buttons">
            <button disabled={frozen} onClick={() => { setDraft(loaded.prev); setLoaded(null); }}>Undo import</button>
          </div>
        </>
      )}
    </div>
  );
}

/** Spec §8 (you: always warn). Worked out on EVERY render from the draft as it is now and the
 *  drone's position now: it can't go stale, and it comes back after selecting another drone.
 *  Any point counts (a swapped lat/lon on point 5), not only point 1. */
export function FarWarning({ snap, points, frozen, setDraft }: {
  snap: Snapshot; points: Waypoint[]; frozen: boolean; setDraft: (pts: Waypoint[]) => void;
}) {
  const id = snap.drone_id;
  if (points.length === 0) return null;
  const { lat, lon } = snap.position;
  if (!hasFix(snap.position)) {
    return <div className="command-hint">Drone {id} has no position yet, so we can't check how far this route is.</div>;
  }
  const far_m = farthestMeters(points, { lat: lat!, lon: lon! });
  if (far_m <= FAR_IMPORT_M) return null;
  return (
    <>
      <div className="command-status error">This route has a point {(far_m / 1000).toFixed(1)} km from drone {id}.</div>
      <div className="command-buttons">
        <button disabled={frozen} onClick={() => setDraft(moveRouteTo(points, lat!, lon!))}>
          Move next to drone {id}
        </button>
      </div>
    </>
  );
}

/** Outside editing: save the route the drone ACCEPTED (not a draft). */
export function SaveRoute({ snap, route }: { snap: Snapshot; route: Waypoint[] }) {
  // Home = where the drone is; with no fix, point 1. Its sea-level height is written as 0.
  const home = hasFix(snap.position) ? { lat: snap.position.lat!, lon: snap.position.lon! } : route[0];
  const name = `drone-${snap.drone_id}-route`;
  return (
    <div className="command-buttons">
      <button onClick={() => download(toPlan(route, home), `${name}.plan`)}>Save .plan</button>
      <button onClick={() => download(toWaypoints(route, home), `${name}.waypoints`)}>Save .waypoints</button>
    </div>
  );
}

function download(text: string, fileName: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
