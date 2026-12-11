// The route editor panel (Lesson 8; route files Lesson 9): the draft's points with a height box and a delete
// button each, then Upload / Clear / Cancel. Drawing itself happens on the map (MapView).
// The draft is the page's; only an upload the drone ACCEPTS changes the drone's route.
import {
  canUploadRoute, draftProblem, MAX_ALT_M, MIN_ALT_M, removePoint, setAltitude, type Snapshot, type Waypoint,
} from "@skylink/core";
import { FarWarning, LoadRouteFile, SaveRoute } from "./RouteFiles.tsx";
import { REPLAY, REPO_URL } from "./mode.ts";
import { latestCommand, uploadRoute, useFleet } from "./store.ts";

export function RouteEditor({ snap, linkOk }: { snap: Snapshot; linkOk: boolean }) {
  const id = snap.drone_id;
  const editor = useFleet((s) => s.editor);
  const dispatch = useFleet((s) => s.dispatch);
  const last = useFleet((s) => latestCommand(s.commands, id));
  const uploading = last?.action === "upload_route" && last.status === "pending";
  const route = useFleet((s) => s.routes[id]); // the drone's ACCEPTED route (not a draft)
  const save = route && route.length > 0 ? <SaveRoute snap={snap} route={route} /> : null;

  if (!editor) {
    return (
      <div className="route-editor">
        <button onClick={() => dispatch({ kind: "edit-start", droneId: id })}>Edit route</button>
        {save}
      </div>
    );
  }
  if (editor.droneId !== id) {
    return (
      <div className="route-editor">
        <div className="command-hint">You are editing drone {editor.droneId}'s route. Select that drone to go on.</div>
        {/* Not while its upload waits: Cancel can't stop an upload, so it would only mislead. */}
        <button disabled={editor.requestId !== null} onClick={() => dispatch({ kind: "edit-cancel" })}>
          Cancel that edit
        </button>
        {save}
      </div>
    );
  }

  const { points } = editor;
  const frozen = editor.requestId !== null; // our upload waits for the drone's answer
  const problem = draftProblem(points);
  const setDraft = (next: Waypoint[]) => dispatch({ kind: "draft", points: next });
  // An empty box is NaN, not 0: draftProblem then names the point (a 0 would quietly pass as a number).
  const height = (text: string) => (text.trim() === "" ? NaN : Number(text));

  return (
    <div className="route-editor editing">
      <div className="command-hint">
        Click the map to add a point. Drag a point to move it. Click a point to delete it.
      </div>
      <LoadRouteFile points={points} frozen={frozen} setDraft={setDraft} />
      <FarWarning snap={snap} points={points} frozen={frozen} setDraft={setDraft} />
      <ol className="draft-points">
        {points.map((p, i) => (
          <li key={i}>
            <span>{p.lat.toFixed(6)}, {p.lon.toFixed(6)}</span>
            <label>
              height{" "}
              <input type="number" aria-label={`Height of point ${i + 1}`} min={MIN_ALT_M} max={MAX_ALT_M}
                step={1} disabled={frozen}
                value={Number.isNaN(p.alt_m) ? "" : p.alt_m}
                onChange={(e) => setDraft(setAltitude(points, i, height(e.target.value)))} /> m
            </label>
            <button aria-label={`Delete point ${i + 1}`} disabled={frozen}
              onClick={() => setDraft(removePoint(points, i))}>×</button>
          </li>
        ))}
      </ol>
      {problem && <div className="command-hint">{problem}</div>}
      {REPLAY && (
        <div className="command-hint">
          This page plays recordings: a route can be drawn and saved here, but not flown.
          To fly it, run skylink live with the simulator (<a href={REPO_URL}>how</a>).
        </div>
      )}
      <div className="command-buttons">
        {!REPLAY && <button className="upload" disabled={frozen || uploading || problem !== null || !canUploadRoute(snap, linkOk)}
          onClick={() => uploadRoute(id, points)}>
          Upload route
        </button>}
        <button disabled={frozen || points.length === 0} onClick={() => setDraft([])}>Clear</button>
        <button disabled={frozen} onClick={() => dispatch({ kind: "edit-cancel" })}>Cancel</button>
      </div>
      {frozen && <div className="command-hint">Waiting for the drone's answer…</div>}
    </div>
  );
}
