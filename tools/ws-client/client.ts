// Lesson 4: prints what the bridge sends.
// Run: pnpm -F @skylink/ws-client start (with the bridge running: cd bridge && uv run bridge)
import { eventLine, snapshotLine } from "./format.ts";
import type { BridgeMessage } from "@skylink/core";

const URL = process.env.SKYLINK_WS ?? "ws://127.0.0.1:8765";
const PRINT_EVERY = 5; // 5 snapshots a second per drone is too fast to read: print 1 in 5

const lastSeq = new Map<number, number>(); // drone_id -> last seq we got

const ws = new WebSocket(URL);

ws.addEventListener("open", () => console.log(`connected to ${URL}`));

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
