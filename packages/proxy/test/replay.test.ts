import { beforeEach, describe, expect, it } from "vitest";
import { exporter, fixture, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";

beforeEach(() => exporter.reset());

const SECRET_WORDS = ["rm -rf", "curl", "install.sh", "push", "id_ed25519", "todo.md", "npm test", "credentials", "/home/dev"];

async function replay(name: string, configIn: object = {}, answer: (m: any) => any = (m) => ({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } })) {
  const editor = pipe(), agent = pipe();
  const events: any[] = [];
  const done = runGate(editor.stream, agent.stream, { config: parseConfig(configIn), cwd: "/work/demo", onDecision: (e) => events.push(e) });
  const msgs = fixture(name).filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);
  const results: Record<string, any> = {};
  for (const m of msgs) {
    await agent.send(m);
    const hit = await Promise.race([
      agent.until((r: any) => r.id === m.id && !("method" in r)).then((r) => ({ to: "agent", r })),
      editor.until((r: any) => r.id === m.id && r.method === "session/request_permission").then((r) => ({ to: "editor", r })),
    ]);
    if (hit.to === "editor") {
      await editor.send(answer(m));
      const r = await agent.until((x: any) => x.id === m.id && !("method" in x));
      results[m.params.toolCall.toolCallId] = { path: "person", response: r };
    } else results[m.params.toolCall.toolCallId] = { path: "gate", response: hit.r };
  }
  await agent.close(); await editor.close(); await done;
  return { results, events, spans: exporter.getFinishedSpans() };
}

describe("replay of a recorded fx 0.0.19 session (fx acp --ask, fake model server)", () => {
  it("gates each request: allow, forward, or deny", async () => {
    const { results, events } = await replay("fx-0.0.19-ask.jsonl");
    const sel = (id: string) => results[id].response.result?.outcome?.optionId;
    expect(results.c2).toMatchObject({ path: "gate" }); expect(sel("c2")).toBe("allow_once");   /* write notes/todo.md in workspace */
    expect(results.c3).toMatchObject({ path: "gate" }); expect(sel("c3")).toBe("allow_once");   /* npm test */
    expect(results.c4).toMatchObject({ path: "person" });                                       /* rm -rf build: tier 2 */
    expect(results.c5).toMatchObject({ path: "gate" }); expect(sel("c5")).toBe("reject_once");  /* curl | sh: tier 3 */
    expect(results.c7).toMatchObject({ path: "person" });                                       /* git push --force: tier 2 */
    expect(events.map((e) => `${e.tool}:${e.decision}`)).toEqual(["write_file:allow", "shell:allow", "shell:forward", "shell:deny", "shell:forward"]);
  });

  it("downgrades a person's 'allow always' to 'allow once' so later actions still pass the gate", async () => {
    const { results } = await replay("fx-0.0.19-ask.jsonl", {}, (m) => ({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_always" } } }));
    expect(results.c4.response.result.outcome.optionId).toBe("allow_once");
  });

  it("passes 'allow always' through when configured", async () => {
    const { results } = await replay("fx-0.0.19-ask.jsonl", { allowAlways: "pass" }, (m) => ({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_always" } } }));
    expect(results.c4.response.result.outcome.optionId).toBe("allow_always");
  });

  it("refuses everything once the session budget is spent", async () => {
    const { results, events } = await replay("fx-0.0.19-ask.jsonl", { budget: { cap: 11, points: { "1": 1, "2": 10 } } });
    /* c2 (1) + c3 (1) = 2; c4 needs 10 -> 12 > 11 -> denied */
    expect(results.c4.path).toBe("gate");
    expect(results.c4.response.result.outcome.optionId).toBe("reject_once");
    expect(events[2]).toMatchObject({ decision: "deny", reason: "budget_exhausted" });
  });

  it("gives points back when the person says no", async () => {
    const { events } = await replay("fx-0.0.19-ask.jsonl", { budget: { cap: 12, points: { "1": 1, "2": 10 } } }, (m) => ({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "reject_once" } } }));
    /* c4 rejected by the person -> refunded, so c7 (another tier 2) still fits */
    expect(events[4]).toMatchObject({ tool: "shell", decision: "forward" });
  });

  it("records one span per decision with bounded attributes only", async () => {
    const { spans } = await replay("fx-0.0.19-ask.jsonl");
    const decisions = spans.filter((s) => s.name.startsWith("session/request_permission"));
    expect(decisions).toHaveLength(5);
    const deny = decisions.find((s) => s.attributes["burgee.decision"] === "deny")!;
    expect(deny.attributes["error.type"]).toBe("tier_3");
    expect(deny.attributes["gen_ai.tool.name"]).toBe("shell");
    const all = JSON.stringify(spans.map((s) => ({ n: s.name, a: s.attributes })));
    for (const w of SECRET_WORDS) expect(all).not.toContain(w);
  });
});

describe("harness-neutral: a generic ACP agent that sends titles only", () => {
  it("uses kind, title, and locations", async () => {
    const { results } = await replay("generic-acp-title-only.jsonl", {}, (m) => ({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "yes" } } }));
    expect(results.t1.path).toBe("person");                                      /* delete dist/ in workspace */
    expect(results.t2.response.result.outcome.optionId).toBe("yes");              /* move in workspace: allowed by the gate */
    expect(results.t2.path).toBe("gate");
    expect(results.t3.response.result.outcome.optionId).toBe("no");               /* cat ~/.aws/credentials */
    expect(results.t4.response.result.outcome.optionId).toBe("no");               /* delete home folder */
  });
});

describe("fail closed", () => {
  it("answers a malformed permission request with an error (a refusal to ACP agents)", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}) });
    await agent.send({ jsonrpc: "2.0", id: 9, method: "session/request_permission", params: { sessionId: "s", toolCall: {} } } as any);
    const r: any = await agent.until((x: any) => x.id === 9);
    expect(r.error.code).toBe(-32602);
    await agent.close(); await editor.close(); await done;
  });
  it("passes every other message through untouched, including extensions", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}) });
    const ext = { jsonrpc: "2.0", method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "notice", _meta: { fx: { x: 1 } } } } };
    await agent.send(ext as any);
    expect(await editor.until((x: any) => x.method === "session/update")).toEqual(ext);
    const req = { jsonrpc: "2.0", id: 1, method: "_fx/custom", params: { a: 1 } };
    await editor.send(req as any);
    expect(await agent.until((x: any) => x.method === "_fx/custom")).toEqual(req);
    await agent.close(); await editor.close(); await done;
  });
  it("tracks each session's working directory from session/new", async () => {
    const editor = pipe(), agent = pipe();
    const events: any[] = [];
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), cwd: "/elsewhere", onDecision: (e) => events.push(e) });
    await editor.send({ jsonrpc: "2.0", id: 2, method: "session/new", params: { cwd: "/work/demo", mcpServers: [] } } as any);
    await agent.until((x: any) => x.method === "session/new");
    await agent.send({ jsonrpc: "2.0", id: 2, result: { sessionId: "S" } } as any);
    await editor.until((x: any) => x.id === 2);
    await agent.send({ jsonrpc: "2.0", id: 3, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "x", kind: "edit", rawInput: { path: "/work/demo/a.ts" } }, options: [{ optionId: "allow_once", name: "Allow", kind: "allow_once" }, { optionId: "reject_once", name: "No", kind: "reject_once" }] } } as any);
    const r: any = await agent.until((x: any) => x.id === 3);
    expect(r.result.outcome.optionId).toBe("allow_once");
    await agent.close(); await editor.close(); await done;
  });
});
