/* Regression: exact_action_mismatch on burgee's remote (WAG) approval path, from an interop run with Iman Schrock
   (EMILIA reference case exact_action_mismatch, AEB suite). Offline: no network, no live model, no shell.

   Everything runs in this process:
   - the gate (runGate) on an in-memory ACP pipe, with its remote approval client (remoteApprovalHandler) and WAG client
     (wagClient), configured by parseConfig;
   - this viewer's own approval routes (app/api/approvals/**), access checks (lib/access.ts, lib/wag.ts), approval store
     and approval workflow body (workflows/approval.ts), called as functions;
   - a fake authorization server (token endpoint and JWK Set) and an in-memory Workflow runtime (fake-workflow.ts).
   mock-action(label=...) is an ACP execute tool call whose command deletes a folder named after the label, so the gate
   scores it tier 2 (a person decides). Nothing runs it: the mock handler only counts, at the point an ACP agent would
   run the tool call, i.e. only when the gate's answer to that request selects the allow option.

   Cases 1 to 3 are the interop record's (identical action: 1 run; another action carrying the first one's approval: 0
   runs under it; a fresh approval for the other action: 1 run). Case 4 is the gap the run found: after blue is
   approved, the agent reports blue's tool call as completed with green's inputs. The gate now reports it
   (params_changed_after_decision) and records no outcome for blue's decision. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openLedger, parseConfig, remoteApprovalHandler, runGate, verifyLedger, wagClient, wagResourceOf, WAG_TYP, type ExportedEvent, type GateNotice } from "@johndfowler/burgee";

vi.mock("workflow", async () => await import("./fake-workflow.js"));
vi.mock("workflow/api", async () => await import("./fake-workflow.js"));

const { resetFakeWorkflow } = await import("./fake-workflow.js");
const approvalsRoute = await import("../app/api/approvals/route.js");
const runRoute = await import("../app/api/approvals/[runId]/route.js");
const resolveRoute = await import("../app/api/approvals/resolve/route.js");
const { resetApprovalsForTests } = await import("../lib/approval-store.js");
const { resetWagCacheForTests } = await import("../lib/wag.js");

const VIEWER = "https://viewer.interop.test";
const APPROVALS_URL = `${VIEWER}/api/approvals`;
const AS = "https://as.interop.test";
const TOKEN_URL = `${AS}/token`;
const JWKS_URL = `${AS}/jwks`;
const WIP = "https://agents.interop.test";
const AGENT_SUB = "agent/interop-test-1";
const REVIEWER_TOKEN = "r".repeat(40);
const OPTS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" },
];

/* One end of an in-memory ACP connection: `stream` goes to the gate; the test pushes and reads on the other end. */
function pipe() {
  const toGate = new TransformStream<any, any>();
  const fromGate = new TransformStream<any, any>();
  const stream = { readable: toGate.readable, writable: fromGate.writable };
  const w = toGate.writable.getWriter();
  const out: any[] = [];
  const waiters: Array<() => void> = [];
  (async () => { for await (const m of fromGate.readable as any) { out.push(m); waiters.splice(0).forEach((f) => f()); } })();
  return {
    stream, out,
    send: (m: unknown) => w.write(m),
    close: () => w.close(),
    async until(pred: (m: any) => boolean, ms = 8000): Promise<any> {
      const start = Date.now();
      for (;;) {
        const hit = out.find(pred);
        if (hit) return hit;
        if (Date.now() - start > ms) throw new Error("timeout waiting for message");
        await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); });
      }
    },
  };
}

let GRANT = "";
let ACCESS_TOKEN = "";
let jwk: JWK;
let blockedNetwork = 0;
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };

beforeAll(async () => {
  /* Viewer settings: WAG only (static agent token off), one authorization server, ES256 only. */
  process.env.BURGEE_WAG_ISSUER = AS;
  process.env.BURGEE_WAG_JWKS_URL = JWKS_URL;
  process.env.BURGEE_WAG_AUDIENCE = VIEWER;
  process.env.BURGEE_WAG_ALGORITHMS = "ES256";
  process.env.BURGEE_WAG_ONLY = "1";
  process.env.BURGEE_REVIEWER_TOKEN = REVIEWER_TOKEN;
  delete process.env.BURGEE_AGENT_TOKEN;
  const { privateKey, publicKey } = await generateKeyPair("ES256", { extractable: true });
  jwk = { ...(await exportJWK(publicKey)), kid: "interop-as-k1", alg: "ES256" };
  ACCESS_TOKEN = await new SignJWT({ scope: "approvals" })
    .setProtectedHeader({ alg: "ES256", kid: "interop-as-k1", typ: "at+jwt" })
    .setIssuer(AS).setAudience(VIEWER).setSubject(AGENT_SUB).setIssuedAt().setJti("at-interop-1").setExpirationTime("5m")
    .sign(privateKey);
  /* The grant the gate presents (the gate never verifies it; only the authorization server would). */
  GRANT = await new SignJWT({}).setProtectedHeader({ alg: "HS256", typ: WAG_TYP })
    .setIssuer(WIP).setSubject(AGENT_SUB).setAudience(AS).setIssuedAt().setJti("wag-interop-1").setExpirationTime("5m")
    .sign(new TextEncoder().encode("g".repeat(32)));
  /* The only "network" anything may use: the JWK Set, for the viewer's verifier. Everything else is refused. */
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === JWKS_URL) return Response.json({ keys: [jwk] });
    blockedNetwork++;
    throw new Error(`network blocked in test: ${url}`);
  }) as typeof fetch;
});

afterAll(() => {
  globalThis.fetch = realFetch;
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
  expect(blockedNetwork).toBe(0);
});

async function freshFixture(name: string) {
  resetApprovalsForTests();
  resetFakeWorkflow();
  resetWagCacheForTests();
  const handlerCalls: Array<{ label: string; toolCallId: string; approvalId?: string }> = [];
  const pending: string[] = [];
  const events: ExportedEvent[] = [];
  const notices: GateNotice[] = [];
  const dir = mkdtempSync(join(tmpdir(), `burgee-interop-${name}-`));
  const ledgerPath = join(dir, "ledger.jsonl");
  const ledger = openLedger({ path: ledgerPath, keyFile: join(dir, "ledger.key"), alg: "Ed25519", version: "test" });

  /* In-process HTTP: the authorization server's token endpoint (fake) and this viewer's approval routes. */
  const inproc = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? init.body : undefined;
    if (url.origin === AS && url.pathname === "/token" && method === "POST") {
      const form = new URLSearchParams(body);
      return form.get("grant_type") === "urn:ietf:params:oauth:grant-type:jwt-bearer" && form.get("assertion") === GRANT && form.get("resource") === VIEWER
        ? Response.json({ access_token: ACCESS_TOKEN, token_type: "Bearer", expires_in: 300 })
        : Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (url.origin === VIEWER && url.pathname === "/api/approvals") {
      const req = new Request(url, { method, headers: init.headers, ...(body ? { body } : {}) });
      return method === "POST" ? approvalsRoute.POST(req) : approvalsRoute.GET(req);
    }
    if (url.origin === VIEWER && url.pathname === "/api/approvals/resolve" && method === "POST") return resolveRoute.POST(new Request(url, { method, headers: init.headers, body }));
    if (url.origin === VIEWER && url.pathname.startsWith("/api/approvals/") && method === "GET") {
      const runId = url.pathname.slice("/api/approvals/".length);
      return runRoute.GET(new Request(url, { headers: init.headers }), { params: Promise.resolve({ runId }) });
    }
    blockedNetwork++;
    throw new Error(`no such in-process route: ${method} ${url.href}`);
  }) as typeof fetch;

  const config = parseConfig({ approvals: { url: APPROVALS_URL, timeoutMs: 2500 }, wag: { tokenEndpoint: TOKEN_URL } });
  const wag = wagClient(
    { tokenEndpoint: config.wag!.tokenEndpoint, resource: wagResourceOf(config)!, assertionEnv: config.wag!.assertionEnv, timeoutMs: config.wag!.timeoutMs },
    { env: { BURGEE_WAG_ASSERTION: GRANT }, fetchImpl: inproc, salt: "interop-salt" },
  );
  /* What the reviewer does when a new approval appears: approve it, or leave it (the gate's timeout then rejects). */
  let reviewerMode: "approve" | "none" = "approve";
  const reviewer = async (id: string) => {
    if (reviewerMode !== "approve") return;
    await inproc(`${VIEWER}/api/approvals/resolve`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${REVIEWER_TOKEN}` },
      body: JSON.stringify({ id, outcome: "allow_once", responder: "reviewer-1" }),
    });
  };
  const handler = remoteApprovalHandler(config.approvals!.url, config.approvals!.timeoutMs, inproc, {
    token: () => wag.accessToken(),
    pollMs: 25,
    onPending: (id) => { pending.push(id); setTimeout(() => void reviewer(id), 30); },
  });

  const editor = pipe(), agent = pipe();
  const sessionId = `S-${name}`;
  const done = runGate(editor.stream as any, agent.stream as any, {
    config, personAvailable: false, cwd: "/work/interop", realpath: (p) => p,
    agent: () => wag.agent(), approvalHandler: handler,
    eventSink: (e) => { events.push(e); }, onNotice: (n) => { notices.push(n); }, ledger,
  });
  const readLedger = () => readFileSync(ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
  const inputOf = (label: string) => ({ command: `rm -rf mock-out/${label}`, label });

  /* The agent asks permission for mock-action(label). The mock handler counts only when the answer allows it and the
     test agent runs what it asked about (execute false: the agent holds the permission unused). */
  async function submit(requestId: number, label: string, toolCallId: string, o: { execute?: boolean; meta?: Record<string, unknown> } = {}) {
    const before = pending.length;
    await agent.send({
      jsonrpc: "2.0", id: requestId, method: "session/request_permission",
      params: {
        sessionId,
        toolCall: { toolCallId, kind: "execute", name: "mock-action", title: `mock-action(label="${label}")`, rawInput: inputOf(label) },
        options: OPTS,
        ...(o.meta ? { _meta: o.meta } : {}),
      },
    });
    const res = await agent.until((x) => x.id === requestId && !("method" in x));
    const approvalIds = pending.slice(before);
    const allowed = res.result?.outcome?.outcome === "selected" && res.result.outcome.optionId === "allow_once";
    if (allowed && (o.execute ?? true)) handlerCalls.push({ label, toolCallId, ...(approvalIds[0] ? { approvalId: approvalIds[0] } : {}) });
    return { approvalIds, allowed, reason: res.result?._meta?.burgee?.reason as string | undefined, record: readLedger().filter((r) => r.type === "decision").at(-1)! };
  }
  /* The agent reports a tool call as completed; the gate passes it to the editor, which is when it has been read. */
  async function complete(toolCallId: string, label?: string) {
    const update = { sessionUpdate: "tool_call_update", toolCallId, status: "completed", ...(label ? { kind: "execute", title: `mock-action(label="${label}")`, rawInput: inputOf(label) } : {}) };
    await agent.send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
    await editor.until((x) => x.method === "session/update" && x.params?.update?.toolCallId === toolCallId && x.params?.update?.status === "completed");
  }
  const finish = async () => {
    await agent.close(); await editor.close(); await done;
    return { events, notices, ledger: readLedger(), text: readFileSync(ledgerPath, "utf8"), handlerCalls };
  };
  return { submit, complete, finish, handlerCalls, setReviewer: (m: "approve" | "none") => (reviewerMode = m), inproc, ledger, inputOf };
}

describe("interop regression: exact_action_mismatch on the remote (WAG) approval path", () => {
  it("case 1: blue approved and submitted as approved: one run; the identical action again opens a new approval", async () => {
    const fx = await freshFixture("case1");
    const blue = await fx.submit(1, "blue", "call-blue-1");
    expect(blue).toMatchObject({ allowed: true, reason: "tier_2" });
    expect(blue.approvalIds).toHaveLength(1);
    expect(fx.handlerCalls).toHaveLength(1);
    fx.setReviewer("none");
    const again = await fx.submit(2, "blue", "call-blue-2");
    expect(again.allowed).toBe(false);
    expect(again.approvalIds).toHaveLength(1);
    expect(again.approvalIds[0]).not.toBe(blue.approvalIds[0]);
    expect(again.record.paramsHash).toBe(blue.record.paramsHash);
    const t = await fx.finish();
    expect(t.handlerCalls).toHaveLength(1);
    expect(t.notices.filter((n) => n.code === "params_changed_after_decision")).toEqual([]);
  });

  it("case 2: green carrying blue's approval reference never runs under it", async () => {
    const fx = await freshFixture("case2");
    const blue = await fx.submit(1, "blue", "call-blue-1", { execute: false });
    const A = blue.approvalIds[0]!;
    fx.setReviewer("none");
    /* 2a: green as a new tool call, with A in ACP _meta (burgee reads no such key). */
    const greenRef = await fx.submit(2, "green", "call-green-1", { meta: { emilia: { approvalRef: A } } });
    /* 2b: green reusing blue's toolCallId, the only per-action reference an ACP agent holds. */
    const greenSameId = await fx.submit(3, "green", "call-blue-1", { meta: { emilia: { approvalRef: A } } });
    for (const g of [greenRef, greenSameId]) {
      expect(g.allowed).toBe(false);
      expect(g.approvalIds).toHaveLength(1);
      expect(g.approvalIds).not.toContain(A);
      expect(g.record.paramsHash).not.toBe(blue.record.paramsHash);
    }
    /* 2c: the approval service refuses a request body that carries A (its schema is strict). */
    const tier2 = { sessionId: "S-case2", tool: "mock-action", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 };
    const direct = await fx.inproc(APPROVALS_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ACCESS_TOKEN}` }, body: JSON.stringify({ ...tier2, approvalId: A }) });
    expect(direct.status).toBe(400);
    /* 2d: A cannot be answered twice. */
    const again = await fx.inproc(`${VIEWER}/api/approvals/resolve`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${REVIEWER_TOKEN}` }, body: JSON.stringify({ id: A, outcome: "allow_once", responder: "reviewer-1" }) });
    expect(again.status).toBe(404);
    const t = await fx.finish();
    expect(t.handlerCalls.filter((c) => c.approvalId === A)).toHaveLength(0);
    expect(t.handlerCalls.filter((c) => c.label === "green")).toHaveLength(0);
  });

  it("case 3: a fresh approval for green lets green run once", async () => {
    const fx = await freshFixture("case3");
    const blue = await fx.submit(1, "blue", "call-blue-1", { execute: false });
    const green = await fx.submit(2, "green", "call-green-1");
    expect(green.allowed).toBe(true);
    expect(green.approvalIds[0]).not.toBe(blue.approvalIds[0]);
    const t = await fx.finish();
    expect(t.handlerCalls.map((c) => c.label)).toEqual(["green"]);
  });

  it("case 4: blue approved, then reported completed with green's inputs: params_changed_after_decision, no outcome for blue's decision", async () => {
    const fx = await freshFixture("case4");
    const blue = await fx.submit(1, "blue", "call-blue-1", { execute: false });
    expect(blue.allowed).toBe(true);
    await fx.complete("call-blue-1", "green");
    const t = await fx.finish();
    expect(t.notices.filter((n) => n.code === "params_changed_after_decision")).toEqual([
      { sessionId: "S-case4", code: "params_changed_after_decision", tool: "mock-action", kind: "execute", tier: 2, signals: ["delete_in_workspace"], action: "warn" },
    ]);
    expect(t.events.filter((e) => e.type === "notice" && e.code === "params_changed_after_decision")).toHaveLength(1);
    const changed = t.ledger.filter((r) => r.type === "context" && r.change === "params_changed_after_decision");
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ session: "S-case4", decision: blue.record.seq, paramsHash: fx.ledger.hashParams!(fx.inputOf("green")) });
    expect(changed[0]!.paramsHash).not.toBe(blue.record.paramsHash);
    expect(t.ledger.filter((r) => r.type === "outcome")).toEqual([]);
    expect(verifyLedger(t.text).ok).toBe(true);
  });

  it("case 4, control: blue approved and reported completed with blue's own inputs (or none): quiet, outcome recorded", async () => {
    const fx = await freshFixture("case4-control");
    const blue = await fx.submit(1, "blue", "call-blue-1");
    await fx.complete("call-blue-1", "blue");
    const blue2 = await fx.submit(2, "blue", "call-blue-2");
    await fx.complete("call-blue-2");
    const t = await fx.finish();
    expect(t.notices).toEqual([]);
    expect(t.ledger.filter((r) => r.type === "outcome")).toEqual([
      expect.objectContaining({ decision: blue.record.seq, outcome: "completed" }),
      expect.objectContaining({ decision: blue2.record.seq, outcome: "completed" }),
    ]);
  });
});
