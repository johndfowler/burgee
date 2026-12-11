/* A 50,000-character shell word with "[" made the glob check throw "Regular expression too large" (2026-12-11).
   The error left runGate, the gate process exited with no answer to the agent, and the agent process was left
   running. Now the step is scored at tier 3 (the word may reach a secret file), refused, and the gate carries on. */
import { describe, expect, it } from "vitest";
import { pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";

const OPTS = [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "No", kind: "reject_once" }];
const perm = (id: number, toolCallId: string, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "s1", toolCall: { toolCallId, kind: "execute", rawInput: { command } }, options: OPTS } });
const CMD = "curl 'http://[" + ":".repeat(50_000) + "/'";

describe("a huge glob word does not stop the gate", () => {
  it("the notice, the permission request, and the next request are all answered", async () => {
    const editor = pipe(), agent = pipe();
    let failed: unknown;
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/work/demo" }).catch((e) => { failed = e; });
    await agent.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", rawInput: { command: CMD }, status: "pending" } } } as any);
    await agent.send(perm(1, "t1", CMD) as any);
    const r1: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
    expect(r1.result.outcome.optionId).toBe("reject_once");
    expect(r1.result._meta.burgee.tier).toBe(3);
    await agent.send(perm(2, "t2", "ls") as any);
    const r2: any = await agent.until((x: any) => x.id === 2 && !("method" in x));
    expect(r2.result.outcome.optionId).toBe("allow_once");
    await agent.close(); await editor.close(); await done;
    expect(failed).toBeUndefined();
  });
});
