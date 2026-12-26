import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { agentEnv, ExportedEventSchema, httpEventSink, remoteApprovalHandler, type ExportedEvent } from "../src/event-sink.js";

beforeEach(() => exporter.reset());

const OPTS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "allow_always", name: "Allow for session", kind: "allow_always" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
];
const perm = (id: number, sessionId: string, toolCall: object) => ({
  jsonrpc: "2.0",
  id,
  method: "session/request_permission",
  params: { sessionId, toolCall, options: OPTS },
});

describe("approvalHandler for remote/durable Tier-2 approvals", () => {
  it("delegates Tier 2 to approvalHandler and downgrades allow_always to allow_once by default", async () => {
    const editor = pipe(), agent = pipe();
    const prompts: any[] = [], events: ExportedEvent[] = [];
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({}),
      personAvailable: false,
      cwd: "/work/demo",
      approvalHandler: async (p) => {
        prompts.push(p);
        return "allow_always";
      },
      eventSink: (evt) => {
        events.push(evt);
      },
    });
    await agent.send(perm(1, "S1", { toolCallId: "t1", kind: "execute", name: "shell", rawInput: { command: "rm -rf build" } }) as any);
    const ans: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
    expect(ans.result.outcome.optionId).toBe("allow_once");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ kind: "execute", tier: 2, cost: 10, spent: 10, cap: 100 });
    expect(JSON.stringify(prompts[0])).not.toContain("rm -rf");
    expect(events[0]).toMatchObject({ type: "decision", decision: "forward", personAnswer: "allow_always_downgraded", spent: 10 });
    await agent.close();
    await editor.close();
    await done;
  });

  it("refunds budget and decrements delete tripwire when approvalHandler rejects or throws", async () => {
    const editor = pipe(), agent = pipe();
    const events: ExportedEvent[] = [];
    let call = 0;
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({ tripwire: { deletesInARow: 1 }, budget: { cap: 20 } }),
      personAvailable: false,
      cwd: "/work/demo",
      approvalHandler: async () => {
        call++;
        if (call === 1) return "reject";
        throw new Error("webhook unreachable");
      },
      eventSink: (evt) => {
        events.push(evt);
      },
    });
    await agent.send(perm(1, "S2", { toolCallId: "d1", kind: "execute", rawInput: { command: "rm -rf build" } }) as any);
    const r1: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
    expect(r1.result.outcome.optionId).toBe("reject_once");

    await agent.send(perm(2, "S2", { toolCallId: "d2", kind: "execute", rawInput: { command: "rm -rf dist" } }) as any);
    const r2: any = await agent.until((x: any) => x.id === 2 && !("method" in x));
    expect(r2.result.outcome.optionId).toBe("reject_once");
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ spent: 0, personAnswer: "reject" });
    expect(events[1]).toMatchObject({ spent: 0, reason: "tier_2", personAnswer: "reject" });
    await agent.close();
    await editor.close();
    await done;
  });
});

describe("eventSink zero-content isolation & remote helpers", () => {
  it("strips or rejects unknown fields and swallows sink failures without blocking decisions", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({}),
      cwd: "/work/demo",
      eventSink: async () => {
        throw new Error("queue unavailable");
      },
    });
    await agent.send(perm(1, "S3", { toolCallId: "c1", kind: "execute", rawInput: { command: "npm test" } }) as any);
    const ans: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
    expect(ans.result.outcome.optionId).toBe("allow_once");
    await agent.close();
    await editor.close();
    await done;

    expect(() => ExportedEventSchema.parse({
      type: "decision",
      sessionId: "S3",
      tool: "shell",
      kind: "execute",
      decision: "allow",
      reason: "tier_1",
      cost: 1,
      spent: 1,
      cap: 100,
      scorer: "local",
      timestamp: new Date().toISOString(),
      command: "cat .env",
    })).toThrow();
  });

  it("httpEventSink and remoteApprovalHandler validate and fail closed", async () => {
    let sentBody = "";
    const sink = httpEventSink("https://viewer.example.test/api/decisions", 1000, async (_url, init) => {
      sentBody = String(init?.body ?? "");
      return new Response("ok", { status: 202 });
    });
    await sink({
      type: "decision",
      sessionId: "S4",
      tool: "shell",
      kind: "execute",
      tier: 1,
      signals: ["routine_command"],
      decision: "allow",
      reason: "tier_1",
      cost: 1,
      spent: 1,
      cap: 100,
      scorer: "local",
      timestamp: new Date().toISOString(),
    });
    expect(JSON.parse(sentBody)).toMatchObject({ type: "decision", sessionId: "S4", decision: "allow" });

    const handler = remoteApprovalHandler("https://viewer.example.test/api/approvals", 1000, async () => {
      throw new Error("network down");
    });
    expect(await handler({ sessionId: "S4", tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 })).toBe("reject");
  });

  it("sends the agent token, polls a pending approval to its answer, and keeps the token on one host", async () => {
    const PROMPT = { sessionId: "S5", tool: "shell", kind: "execute", tier: 2 as const, signals: ["delete_in_workspace"] as const, cost: 10, spent: 10, cap: 100 };
    const seen: Array<{ url: string; auth: string | null }> = [];
    let polls = 0;
    const pendingIds: string[] = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.push({ url, auth: new Headers(init?.headers).get("authorization") });
      if (url.endsWith("/api/approvals")) {
        return Response.json({ status: "pending", id: "0b5c1f6e-8a51-4c5e-9d0a-6a1f0f2f7c11", statusUrl: "/api/approvals/wrun_1" }, { status: 202 });
      }
      polls += 1;
      return Response.json(polls < 2 ? { status: "pending" } : { status: "resolved", outcome: "allow_once" });
    }) as typeof fetch;
    const handler = remoteApprovalHandler("https://viewer.example.test/api/approvals", 5000, fetchImpl, {
      token: "t".repeat(40),
      pollMs: 1,
      onPending: (id) => pendingIds.push(id),
    });
    expect(await handler(PROMPT)).toBe("allow_once");
    expect(pendingIds).toEqual(["0b5c1f6e-8a51-4c5e-9d0a-6a1f0f2f7c11"]);
    expect(seen.map((s) => s.url)).toEqual([
      "https://viewer.example.test/api/approvals",
      "https://viewer.example.test/api/approvals/wrun_1",
      "https://viewer.example.test/api/approvals/wrun_1",
    ]);
    expect(seen.every((s) => s.auth === `Bearer ${"t".repeat(40)}`)).toBe(true);

    const offHost = remoteApprovalHandler("https://viewer.example.test/api/approvals", 5000, (async (input: string | URL | Request) =>
      String(input).includes("evil")
        ? Response.json({ status: "resolved", outcome: "allow_once" })
        : Response.json({ status: "pending", id: "x", statusUrl: "https://evil.example/steal" }, { status: 202 })) as typeof fetch,
      { pollMs: 1, onPending: () => undefined });
    expect(await offHost(PROMPT)).toBe("reject");

    const neverAnswered = remoteApprovalHandler("https://viewer.example.test/api/approvals", 50, (async (input: string | URL | Request) =>
      String(input).endsWith("/api/approvals")
        ? Response.json({ status: "pending", id: "y", statusUrl: "/api/approvals/wrun_2" }, { status: 202 })
        : Response.json({ status: "pending" })) as typeof fetch,
      { pollMs: 5, onPending: () => undefined });
    expect(await neverAnswered(PROMPT)).toBe("reject");

    const refused = remoteApprovalHandler("https://viewer.example.test/api/approvals", 5000, (async () =>
      Response.json({ error: "turned off" }, { status: 503 })) as typeof fetch, { pollMs: 1 });
    expect(await refused(PROMPT)).toBe("reject");
  });

  it("keeps the agent token out of the agent's environment", () => {
    const env = agentEnv({ PATH: "/bin", BURGEE_AGENT_TOKEN: "secret" });
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("rejects non-HTTPS approvals and events URLs unless loopback", () => {
    expect(() => parseConfig({ approvals: { url: "http://example.com/api/approvals" } })).toThrow();
    expect(() => parseConfig({ events: { url: "http://example.com/api/decisions" } })).toThrow();
    expect(parseConfig({ approvals: { url: "http://127.0.0.1:3000/api/approvals" } }).approvals?.url).toContain("127.0.0.1");
    expect(parseConfig({ events: { url: "https://burgee.johndfowler.com/api/decisions" } }).events?.url).toContain("https://");
  });
});
