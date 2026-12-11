// Lesson 10: the bad-link switch for the selected drone, one row per layer (spec §8.3a).
// Drone -> bridge: the bridge drops MAVLink packets (chaos); the bridge's loss % shows it.
// Bridge -> page: this page drops messages (LossySource); the page's own loss % shows it.
// Either way the same alert rules fire.
import type { Snapshot } from "@skylink/core";
import { commandLine } from "./CommandBar.tsx";
import { REPLAY } from "./mode.ts";
import { latestCommand, sendChaos, setScreenChaos, useFleet } from "./store.ts";

const DROP = 30; // % for the "Drop" buttons: well over the 10 % "degraded" line
const CUT_S = 10; // s for the "Cut" buttons: over the 3 s "link lost" line

export function BadLink({ snap }: { snap: Snapshot }) {
  const id = snap.drone_id;
  const screen = useFleet((s) => s.screenChaos[id]);
  const now = useFleet((s) => s.now);
  const answer = useFleet((s) => latestCommand(s.commands, id, true));
  const c = snap.link.chaos;
  const bridgeText = !c ? "unknown" : c.cut_left_s > 0 ? `cut, ${c.cut_left_s} s left` : c.drop_percent > 0 ? `dropping ${c.drop_percent} %` : "off";
  const cutLeft = screen ? Math.max(0, (screen.cutUntil - now) / 1000) : 0;
  const screenText = !screen ? "off" : cutLeft > 0 ? `cut, ${cutLeft.toFixed(0)} s left` : screen.dropPercent > 0 ? `dropping ${screen.dropPercent} %` : "off";
  return (
    <div className="bad-link">
      {/* Replay: no bridge and no drone, so only the page's own layer can go bad. */}
      {!REPLAY && <div className="bad-link-row">
        <span className="bad-link-label">Bad link, drone → bridge: <b>{bridgeText}</b></span>
        <div className="command-buttons">
          <button onClick={() => sendChaos(id, DROP, 0)}>Drop {DROP} %</button>
          <button onClick={() => sendChaos(id, 0, CUT_S)}>Cut {CUT_S} s</button>
          <button onClick={() => sendChaos(id, 0, 0)}>Off</button>
        </div>
      </div>}
      {!REPLAY && answer && <div className={`command-status ${answer.status}`}>{commandLine(answer)}</div>}
      <div className="bad-link-row">
        <span className="bad-link-label">Bad link, bridge → this page: <b>{screenText}</b></span>
        <div className="command-buttons">
          <button onClick={() => setScreenChaos(id, DROP, 0)}>Drop {DROP} %</button>
          <button onClick={() => setScreenChaos(id, 0, CUT_S)}>Cut {CUT_S} s</button>
          <button onClick={() => setScreenChaos(id, 0, 0)}>Off</button>
        </div>
      </div>
    </div>
  );
}
