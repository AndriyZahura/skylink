import { describe, expect, it } from "vitest";
import { commandLine } from "./CommandBar.tsx";
import type { CommandView } from "./store.ts";

const view = (over: Partial<CommandView>): CommandView =>
  ({ request_id: "r", drone_id: 2, action: "arm", status: "accepted", text: "", sentAt: 0, ...over });

describe("commandLine", () => {
  it("names uploads and the new actions", () => {
    expect(commandLine(view({ action: "upload_route" }))).toBe("Upload route: accepted");
    expect(commandLine(view({ action: "start", status: "refused", text: "no route on this drone: upload one first" })))
      .toBe("Start route: refused (no route on this drone: upload one first)");
    expect(commandLine(view({ action: "resume", status: "pending" }))).toBe("Resume route: sending…");
  });
});
