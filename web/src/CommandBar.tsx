// Command buttons for the selected drone, and how its newest command ended.
// Buttons that make no sense now are disabled (allowedActions), but that is only
// help for the operator: the bridge and ArduPilot still check every command.
import { allowedActions, canUploadRoute, demoPatrol, type Action, type Snapshot } from "@skylink/core";
import { latestCommand, sendCommand, uploadRoute, useFleet, type CommandView, type Request } from "./store.ts";

const BUTTONS: [Action, string][] = [
  ["arm", "Arm"],
  ["disarm", "Disarm"],
  ["takeoff", "Take off (10 m)"],
  ["start", "Start route"],
  ["hold", "Hold"],
  ["resume", "Resume route"],
  ["rtl", "Return home"],
  ["land", "Land"],
];

const ACTION_NAME: Record<Request, string> = {
  arm: "Arm", disarm: "Disarm", takeoff: "Take off", hold: "Hold", rtl: "Return home", land: "Land",
  start: "Start route", resume: "Resume route", upload_route: "Upload route",
};

const STATUS_TEXT: Record<CommandView["status"], string> = {
  pending: "sending…",
  accepted: "accepted",
  refused: "refused",
  no_answer: "no answer",
  superseded: "replaced by a newer command",
  bad_request: "bad request",
  unknown_drone: "unknown drone",
  error: "failed in the bridge",
};

export function commandLine(c: CommandView): string {
  const extra = c.text && c.status !== "superseded" ? ` (${c.text})` : "";
  return `${ACTION_NAME[c.action]}: ${STATUS_TEXT[c.status]}${extra}`;
}

export function CommandBar({ snap, linkOk }: { snap: Snapshot; linkOk: boolean }) {
  const last = useFleet((s) => latestCommand(s.commands, snap.drone_id));
  const hasRoute = useFleet((s) => s.routes[snap.drone_id] != null); // null (unknown) or missing: no
  // While our upload runs, the drone's mission is half rewritten: no Start/Resume, no second upload.
  // (The bridge refuses both anyway, for every client.)
  const uploading = last?.action === "upload_route" && last.status === "pending";
  const allowed = allowedActions(snap, linkOk, hasRoute && !uploading);
  const canUpload = canUploadRoute(snap, linkOk) && !uploading;
  const { lat, lon } = snap.position;
  // Tell the operator WHY Start/Resume or Upload are off (user, 2026-12-07).
  const hints: string[] = [];
  if (linkOk && !hasRoute) hints.push("No route on this drone yet. Upload one to use Start and Resume.");
  if (linkOk && !canUpload && snap.status.landed_state !== null && snap.status.landed_state !== "ON_GROUND") {
    hints.push("Routes change only on the ground or while holding.");
  }
  return (
    <div className="commands">
      <div className="command-buttons">
        {BUTTONS.map(([action, label]) => (
          <button key={action} disabled={!allowed.has(action)}
            onClick={() => sendCommand(snap.drone_id, action)}>
            {label}
          </button>
        ))}
        <button className="upload" disabled={!canUpload}
          onClick={() => uploadRoute(snap.drone_id, demoPatrol(lat!, lon!))}>
          Upload demo patrol
        </button>
      </div>
      {hints.map((h) => <div key={h} className="command-hint">{h}</div>)}
      {last && <div className={`command-status ${last.status}`}>{commandLine(last)}</div>}
    </div>
  );
}
