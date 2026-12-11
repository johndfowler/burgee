import { SignJWT, UnsecuredJWT } from "jose";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { parseConfig, wagResourceOf } from "../src/config.js";
import { agentEnv, ExportedEventSchema, httpEventSink, remoteApprovalHandler, type ExportedEvent } from "../src/event-sink.js";
import { hashAgent, JWT_BEARER, readGrant, wagClient, WAG_TYP } from "../src/wag.js";

/* Offline: grants are signed here with a throwaway key; the token endpoint is a fake fetch. Nothing reaches a network. */
beforeEach(() => exporter.reset());

const NOW = 1_800_000_000;
const KEY = new TextEncoder().encode("k".repeat(32));
const ISS = "https://agents.platform.example";

async function grant(claims: { sub?: string; exp?: number; iss?: string } = {}, typ: string = WAG_TYP): Promise<string> {
  return new SignJWT({ nickname: "Migration helper" })
    .setProtectedHeader({ alg: "HS256", typ })
    .setIssuer(claims.iss ?? ISS)
    .setSubject(claims.sub ?? "agent/7f3d9as3")
    .setAudience("https://as.example")
    .setIssuedAt(NOW - 10)
    .setExpirationTime(claims.exp ?? NOW + 300)
    .setJti("j-1")
    .sign(KEY);
}

const SETTINGS = { tokenEndpoint: "https://as.example/token", resource: "https://viewer.example", assertionEnv: "BURGEE_WAG_ASSERTION", timeoutMs: 1000 };

function fakeAS(answer: () => Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return answer(); }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}
const ok = (body: object) => () => Response.json(body);

describe("reading a grant (local sanity check, not verification)", () => {
  it("accepts a WAG and reads iss and sub", async () => {
    expect(readGrant(await grant(), NOW)).toMatchObject({ iss: ISS, sub: "agent/7f3d9as3" });
  });
  it("refuses a JWT with another typ, an unsigned JWT, an expired grant, a non-https issuer, or junk", async () => {
    expect(readGrant(await grant({}, "JWT"), NOW)).toBeUndefined();
    expect(readGrant(new UnsecuredJWT({ iss: ISS, sub: "a", exp: NOW + 60 }).encode(), NOW)).toBeUndefined();
    expect(readGrant(await grant({ exp: NOW - 1 }), NOW)).toBeUndefined();
    expect(readGrant(await grant({ iss: "http://agents.platform.example" }), NOW)).toBeUndefined();
    expect(readGrant("not.a.jwt", NOW)).toBeUndefined();
    expect(readGrant(undefined, NOW)).toBeUndefined();
  });
});

describe("WAG exchange at the token endpoint", () => {
  it("posts an RFC 7523 jwt-bearer grant with an RFC 8707 resource, and never follows a redirect", async () => {
    const g = await grant();
    const as = fakeAS(ok({ access_token: "at-1", token_type: "Bearer", expires_in: 120 }));
    const c = wagClient(SETTINGS, { env: { BURGEE_WAG_ASSERTION: g }, fetchImpl: as.fetchImpl, now: () => NOW, salt: "s" });
    expect(await c.accessToken()).toBe("at-1");
    const body = new URLSearchParams(String(as.calls[0]!.init.body));
    expect(body.get("grant_type")).toBe(JWT_BEARER);
    expect(body.get("assertion")).toBe(g);
    expect(body.get("resource")).toBe("https://viewer.example");
    expect(as.calls[0]!.init.redirect).toBe("error");
  });

  it("reuses a token until it nears expiry, and never outlives the grant", async () => {
    let t = NOW;
    let n = 0;
    const as = fakeAS(() => Response.json({ access_token: `at-${++n}`, expires_in: 3600, refresh_token: "ignored" }));
    const c = wagClient(SETTINGS, { env: { BURGEE_WAG_ASSERTION: await grant({ exp: NOW + 100 }) }, fetchImpl: as.fetchImpl, now: () => t, salt: "s" });
    expect(await c.accessToken()).toBe("at-1");
    t = NOW + 50;
    expect(await c.accessToken()).toBe("at-1");
    t = NOW + 95; /* within the skew of the grant's expiry: exchange again */
    expect(await c.accessToken()).toBe("at-2");
    t = NOW + 101; /* the grant itself expired: no exchange, no token */
    expect(await c.accessToken()).toBeUndefined();
    expect(as.calls).toHaveLength(2);
  });

  it("gives no token (so: refuse) on a missing grant, an error answer, a wrong token type, or a network error", async () => {
    const none = wagClient(SETTINGS, { env: {}, fetchImpl: fakeAS(ok({ access_token: "x" })).fetchImpl, now: () => NOW });
    expect(await none.accessToken()).toBeUndefined();
    const env = { BURGEE_WAG_ASSERTION: await grant() };
    expect(await wagClient(SETTINGS, { env, fetchImpl: fakeAS(() => Response.json({ error: "invalid_grant" }, { status: 400 })).fetchImpl, now: () => NOW }).accessToken()).toBeUndefined();
    expect(await wagClient(SETTINGS, { env, fetchImpl: fakeAS(ok({ access_token: "x", token_type: "DPoP" })).fetchImpl, now: () => NOW }).accessToken()).toBeUndefined();
    expect(await wagClient(SETTINGS, { env, fetchImpl: fakeAS(ok({ token_type: "Bearer" })).fetchImpl, now: () => NOW }).accessToken()).toBeUndefined();
    const boom = (async () => { throw new Error("down"); }) as unknown as typeof fetch;
    expect(await wagClient(SETTINGS, { env, fetchImpl: boom, now: () => NOW }).accessToken()).toBeUndefined();
  });

  it("reads the grant from a file when configured, fresh each time", async () => {
    let content = await grant({ sub: "agent/a" });
    const c = wagClient({ ...SETTINGS, assertionFile: "/run/secrets/wag" }, { env: {}, readFile: () => content, now: () => NOW, salt: "s", fetchImpl: fakeAS(ok({ access_token: "x" })).fetchImpl });
    expect(c.agent()?.label).toBe("agent/a");
    content = await grant({ sub: "agent/b" });
    expect(c.agent()?.label).toBe("agent/b");
  });

  it("names the agent by issuer and sub, and hashes it with a salt for telemetry", async () => {
    const c = wagClient(SETTINGS, { env: { BURGEE_WAG_ASSERTION: await grant() }, now: () => NOW, salt: "salt-1" });
    const a = c.agent()!;
    expect(a.key).toBe(`${ISS}\u0000agent/7f3d9as3`);
    expect(a.hash).toBe(hashAgent(a.key, "salt-1"));
    expect(a.hash).toMatch(/^[0-9a-f]{16}$/);
    expect(hashAgent(a.key, "salt-2")).not.toBe(a.hash);
    /* Same sub from another issuer is another agent (draft Section 4: never sub alone). */
    const other = wagClient(SETTINGS, { env: { BURGEE_WAG_ASSERTION: await grant({ iss: "https://other.example" }) }, now: () => NOW, salt: "salt-1" }).agent()!;
    expect(other.hash).not.toBe(a.hash);
  });
});

describe("tighten-only wiring", () => {
  it("rejects without sending anything when WAG mode has no token", async () => {
    const as = fakeAS(ok({ outcome: "allow_once" }));
    const handler = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, as.fetchImpl, { token: async () => undefined });
    expect(await handler({ sessionId: "s", tool: "shell", kind: "execute", tier: 2, signals: [], cost: 10, spent: 10, cap: 100 })).toBe("reject");
    expect(as.calls).toHaveLength(0);
  });

  it("sends the access token as a bearer, renewing it for each poll", async () => {
    const seen: string[] = [];
    let step = 0;
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      seen.push(String((init.headers as Record<string, string>).authorization));
      step++;
      return step === 1 ? Response.json({ status: "pending", id: "a1", statusUrl: "/api/approvals/run_1" }, { status: 202 }) : Response.json({ status: "resolved", outcome: "allow_once" });
    }) as unknown as typeof fetch;
    let n = 0;
    const handler = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, fetchImpl, { token: async () => `at-${++n}`, pollMs: 1, onPending: () => undefined });
    expect(await handler({ sessionId: "s", tool: "shell", kind: "execute", tier: 2, signals: [], cost: 10, spent: 10, cap: 100 })).toBe("allow_once");
    expect(seen).toEqual(["Bearer at-1", "Bearer at-2"]);
  });

  it("the event sink sends nothing without a token", async () => {
    const as = fakeAS(ok({}));
    await httpEventSink("https://viewer.example/api/decisions", 1000, as.fetchImpl, async () => undefined)({ type: "notice", sessionId: "s", code: "session_halted", timestamp: new Date(NOW * 1000).toISOString() });
    expect(as.calls).toHaveLength(0);
  });

  it("removes the grant's variable from the agent's environment", () => {
    const env = agentEnv({ PATH: "/bin", BURGEE_AGENT_TOKEN: "t", BURGEE_WAG_ASSERTION: "g" }, ["BURGEE_WAG_ASSERTION"]);
    expect(env).toEqual({ PATH: "/bin" });
  });

  it("event schema takes a 16-hex agent hash and nothing else", () => {
    const base = { type: "decision", sessionId: "s", tool: "shell", kind: "execute", decision: "allow", reason: "tier_1", cost: 1, spent: 1, cap: 100, scorer: "local", timestamp: new Date(NOW * 1000).toISOString() };
    expect(ExportedEventSchema.safeParse({ ...base, agentHash: "0123456789abcdef" }).success).toBe(true);
    expect(ExportedEventSchema.safeParse({ ...base, agentHash: "agent/7f3d9as3" }).success).toBe(false);
  });
});

describe("burgee.json wag block", () => {
  it("is optional, strict, and takes its resource from the approval URL by default", () => {
    expect(parseConfig({}).wag).toBeUndefined();
    const c = parseConfig({ approvals: { url: "https://viewer.example/api/approvals" }, wag: { tokenEndpoint: "https://as.example/token" } });
    expect(c.wag).toMatchObject({ assertionEnv: "BURGEE_WAG_ASSERTION", timeoutMs: 5000 });
    expect(wagResourceOf(c)).toBe("https://viewer.example");
    expect(() => parseConfig({ wag: { tokenEndpoint: "https://as.example/token" } })).toThrow();
    expect(() => parseConfig({ approvals: { url: "https://v.example/a" }, wag: { tokenEndpoint: "http://as.example/token" } })).toThrow();
    expect(() => parseConfig({ approvals: { url: "https://v.example/a" }, wag: { tokenEndpoint: "https://as.example/token", fallback: "static" } })).toThrow();
  });
});

const OPTS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
];
const perm = (id: number, sessionId: string, command: string) => ({
  jsonrpc: "2.0", id, method: "session/request_permission",
  params: { sessionId, toolCall: { toolCallId: `t${id}`, kind: "execute", name: "shell", rawInput: { command } }, options: OPTS },
});

describe("per-agent budget and prompt", () => {
  it("keeps one budget for the agent across sessions, names it in the prompt, and puts only its hash in events", async () => {
    const editor = pipe(), agent = pipe();
    const events: ExportedEvent[] = [];
    const prompts: string[] = [];
    const who = { key: `${ISS}\u0000agent/7f3d9as3`, label: "agent/7f3d9as3", hash: "0123456789abcdef" };
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({ budget: { cap: 15 } }),
      personAvailable: false,
      cwd: "/work/demo",
      agent: () => who,
      approvalHandler: async (p) => { prompts.push(p.message ?? ""); return "allow_once"; },
      eventSink: (e) => { events.push(e); },
    });
    await agent.send(perm(1, "S1", "rm -rf build") as any);
    const a1: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
    expect(a1.result.outcome.optionId).toBe("allow_once");
    /* A new session of the same agent does not get a fresh budget: 10 + 10 > 15. */
    await agent.send(perm(2, "S2", "rm -rf dist") as any);
    const a2: any = await agent.until((x: any) => x.id === 2 && !("method" in x));
    expect(a2.result.outcome.optionId).toBe("reject_once");
    expect(a2.result._meta.burgee.reason).toBe("budget_exhausted");
    expect(prompts[0]).toContain("Agent: agent/7f3d9as3.");
    expect(events.every((e) => e.type !== "decision" || e.agentHash === who.hash)).toBe(true);
    expect(JSON.stringify(events)).not.toContain("7f3d9as3");
    const spans = exporter.getFinishedSpans();
    expect(spans.some((s) => s.attributes["burgee.agent.hash"] === who.hash)).toBe(true);
    expect(JSON.stringify(spans.map((s) => s.attributes))).not.toContain("7f3d9as3");
    await agent.close(); await editor.close(); await done;
  });

  it("without WAG, each session keeps its own budget (unchanged)", async () => {
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig({ budget: { cap: 15 } }),
      personAvailable: false,
      cwd: "/work/demo",
      approvalHandler: async () => "allow_once",
    });
    await agent.send(perm(1, "S1", "rm -rf build") as any);
    await agent.until((x: any) => x.id === 1 && !("method" in x));
    await agent.send(perm(2, "S2", "rm -rf dist") as any);
    const a2: any = await agent.until((x: any) => x.id === 2 && !("method" in x));
    expect(a2.result.outcome.optionId).toBe("allow_once");
    await agent.close(); await editor.close(); await done;
  });
});
