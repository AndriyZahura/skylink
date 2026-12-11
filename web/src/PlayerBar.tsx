// Lesson 12: Play / Pause / Stop for the selected drone's recording (public page only).
// It replaces the command buttons: a recording has no drone behind it to command.
import { useReducer } from "react";
import { getPlayer } from "./player.ts";
import { useFleet } from "./store.ts";

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

export function PlayerBar({ droneId }: { droneId: number }) {
  useFleet((s) => s.now); // the store ticks twice a second: the time moves on
  const [, redraw] = useReducer((x: number) => x + 1, 0); // a click shows at once, not on the next tick
  const player = getPlayer();
  const st = player?.status(droneId);
  if (!player || !st) return null;
  const paused = !st.playing && st.atS > 0 && st.atS < st.durationS;
  const act = (f: () => void) => () => { f(); redraw(); };
  return (
    <div className="player">
      <div className="command-buttons">
        <button disabled={st.playing} onClick={act(() => player.play(droneId))}>{paused ? "Resume" : "Play"}</button>
        <button disabled={!st.playing} onClick={act(() => player.pause(droneId))}>Pause</button>
        <button disabled={!st.playing && st.atS === 0} onClick={act(() => player.stop(droneId))}>Stop</button>
        <span className="player-time">{clock(st.atS)} / {clock(st.durationS)}</span>
      </div>
      <div className="command-hint">
        Recorded flight <b>{st.name}</b> (ArduPilot SITL, real time). Each drone plays on its own clock.
      </div>
    </div>
  );
}
