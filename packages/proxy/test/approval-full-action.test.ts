/* 1.0 item 27: the tier 2 prompt shows the full action to the person in the editor: what will run (the tool call's own
   command, not the agent's title), the resolved targets, the signals' reasons, and the rule ID. A title that is not the
   command is called out (MCP client UI deception). Offline. */
import { describe, expect, it } from "vitest";
import { pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { approvalText, fullActionOf } from "../src/status.js";

const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];

describe("fullActionOf", () => {
  it("reads the command (string or argv) and resolves named paths against the working directory", () => {
    expect(fullActionOf({ rawInput: { command: "rm -rf build" } }, "/w")).toEqual({ command: "rm -rf build", targets: [] });
    expect(fullActionOf({ rawInput: { command: ["git", "push", "--force"] } }, "/w")).toEqual({ command: "git push --force", targets: [] });
    expect(fullActionOf({ rawInput: { path: "src/a.ts" }, locations: [{ path: "/abs/b.ts" }, { path: "src/a.ts" }] }, "/w")).toEqual({ targets: ["/abs/b.ts", "/w/src/a.ts"] });
    expect(fullActionOf({ rawInput: "x" }, undefined)).toEqual({ targets: [] });
  });
});

describe("approvalText with the full action", () => {
  const base = { tool: "shell", kind: "execute", tier: 2 as const, signals: ["delete_in_workspace" as const], preset: "standard" as const };
  it("shows Runs, Target, Why and Rule, and flags a title that is not the command", () => {
    const t = approvalText({ ...base, title: "Clean up the cache", command: "rm -rf build", targets: ["/w/build"], rule: "signal.delete_in_workspace" });
    expect(t).toContain("Runs: `rm -rf build`.");
    expect(t).toContain("Target: /w/build.");
    expect(t).toContain("Rule: signal.delete_in_workspace.");
    expect(t).toContain("Note: the agent's title is not the command that will run");
  });
  it("does not flag a title that is the command, and shows control and bidi characters as U+FFFD", () => {
    expect(approvalText({ ...base, title: "rm -rf build", command: "rm -rf build" })).not.toContain("Note:");
    const t = approvalText({ ...base, command: "echo safe\u202e;hs.lacol/ rm -rf" });
    expect(t).not.toContain("\u202e");
    expect(t).toContain("\ufffd");
  });
  it("lists at most three targets", () => {
    expect(approvalText({ ...base, targets: ["/a", "/b", "/c", "/d", "/e"] })).toContain("Targets: /a, /b, /c and 2 more.");
  });
});

describe("the gate puts the full action on the editor's prompt", () => {
  it("a tier 2 step forwarded to the editor carries the command, target and rule", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo", realpath: (p) => p });
    await agent.send({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "c1", kind: "execute", name: "shell", title: "Tidy up", rawInput: { command: "rm -rf build" } }, options: OPTS } } as any);
    const ask = await editor.until((x: any) => x.id === 1 && x.method === "session/request_permission") as any;
    await agent.close(); await editor.close(); await done;
    const text = ask.params.toolCall.title as string;
    expect(text).toContain("Runs: `rm -rf build`.");
    expect(text).toContain("Rule: signal.");
    expect(text).toContain("Note: the agent's title is not the command");
    expect(ask.params._meta.burgee.prompt).toBe(text);
  });
});
