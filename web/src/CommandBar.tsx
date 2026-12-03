// Command buttons for the selected drone, and how its newest command ended.
// Buttons that make no sense now are disabled (allowedActions), but that is only
// help for the operator: the bridge and ArduPilot still check every command.
import { allowedActions, type Action, type Snapshot } from "@skylink/core";
import { latestCommand, sendCommand, useFleet, type CommandView } from "./store.ts";

const BUTTONS: [Action, string][] = [
  ["arm", "Arm"],
  ["disarm", "Disarm"],
  ["takeoff", "Take off (10 m)"],
  ["hold", "Hold"],
  ["rtl", "Return home"],
  ["land", "Land"],
];

const ACTION_NAME: Record<Action, string> = {
  arm: "Arm", disarm: "Disarm", takeoff: "Take off", hold: "Hold", rtl: "Return home", land: "Land",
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
  const allowed = allowedActions(snap, linkOk);
  return (
    <div className="commands">
      <div className="command-buttons">
        {BUTTONS.map(([action, label]) => (
          <button key={action} disabled={!allowed.has(action)}
            onClick={() => sendCommand(snap.drone_id, action)}>
            {label}
          </button>
        ))}
      </div>
      {last && <div className={`command-status ${last.status}`}>{commandLine(last)}</div>}
    </div>
  );
}
