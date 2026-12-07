// Lesson 4: prints what the bridge sends.
// Run: pnpm -F @skylink/ws-client start (with the bridge running: cd bridge && uv run bridge)
// Lesson 6: also sends one command, with no button rules in the way:
//   pnpm -F @skylink/ws-client start 2 takeoff
// Lesson 7: prints `route` messages; `start 2 start` without a route shows the bridge's refusal.
import { commandResultLine, eventLine, routeLine, snapshotLine } from "./format.ts";
import { ACTIONS, type Action, type BridgeMessage, type CommandMsg } from "@skylink/core";

const URL = process.env.SKYLINK_WS ?? "ws://127.0.0.1:8765";
const PRINT_EVERY = 5; // 5 snapshots a second per drone is too fast to read: print 1 in 5

const lastSeq = new Map<number, number>(); // drone_id -> last seq we got

function commandFromArgs(args: string[]): CommandMsg | null {
  if (args.length === 0) return null;
  const [id, action] = args;
  if (!/^\d+$/.test(id ?? "") || !ACTIONS.includes(action as Action)) {
    console.log(`usage: start <drone_id> <${ACTIONS.join("|")}>`);
    process.exit(2);
  }
  return { type: "command", request_id: `cli-${Date.now()}`, drone_id: Number(id), action: action as Action };
}

const command = commandFromArgs(process.argv.slice(2));
const ws = new WebSocket(URL);

ws.addEventListener("open", () => {
  console.log(`connected to ${URL}`);
  if (command) {
    ws.send(JSON.stringify(command));
    console.log(`sent: drone ${command.drone_id} ${command.action} (${command.request_id})`);
  }
});

ws.addEventListener("message", (event) => {
  const msg = JSON.parse(event.data as string) as BridgeMessage;

  switch (msg.type) {
    case "snapshot": {
      const prev = lastSeq.get(msg.drone_id);
      if (prev !== undefined && msg.seq !== prev + 1) {
        console.log(`drone ${msg.drone_id}: missed ${msg.seq - prev - 1} snapshot(s)`);
      }
      lastSeq.set(msg.drone_id, msg.seq);
      if (msg.seq % PRINT_EVERY === 0) console.log(snapshotLine(msg));
      break;
    }
    case "event":
      console.log(eventLine(msg));
      break;
    case "command_result":
      console.log(commandResultLine(msg));
      break;
    case "route":
      console.log(routeLine(msg));
      break;
    default: {
      const unknown: never = msg;
      console.log("unknown message", unknown);
    }
  }
});

ws.addEventListener("close", (event) => {
  console.log(`disconnected (code ${event.code})`);
  process.exit(1);
});

ws.addEventListener("error", () => console.log(`can't reach ${URL}. Is the bridge running?`));
