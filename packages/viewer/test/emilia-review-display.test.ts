/* Regression (ADR 0021): the interop run with Iman Schrock (EMILIA), second round. With approvals.display on in the gate
   and BURGEE_APPROVAL_DISPLAY=1 here, the same two requests, mock-action(label=blue) and mock-action(label=green), reach
   the reviewer with the operation burgee will run. The reviewer reads each prompt from GET /api/approvals, approves blue
   and explicitly declines green. One blue run, no green run, and each answer maps to exactly one ledger decision record
   (same approval id, the record's paramsHash gives the approval's paramsTag, and the record's displayHash is the
   approval's). The ledger never holds the text. Offline: same harness as emilia-interop.test.ts. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { openLedger, parseConfig, remoteApprovalHandler, runGate, verifyLedger, wagClient, wagResourceOf, WAG_TYP } from "@johndfowler/burgee";

vi.mock("workflow", async () => await import("./fake-workflow.js"));
vi.mock("workflow/api", async () => await import("./fake-workflow.js"));

const { resetFakeWorkflow } = await import("./fake-workflow.js");
const approvalsRoute = await import("../app/api/approvals/route.js");
const runRoute = await import("../app/api/approvals/[runId]/route.js");
const resolveRoute = await import("../app/api/approvals/resolve/route.js");
const { resetApprovalsForTests } = await import("../lib/approval-store.js");
const { reviewerLabel } = await import("../lib/access.js");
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
  process.env.BURGEE_APPROVAL_DISPLAY = "1";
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

function tagOf(paramsHash: string): string {
  return createHash("sha256").update(`burgee approval params v1\0${paramsHash}`, "utf8").digest("hex").slice(0, 32);
}

describe("interop regression: the reviewer reads the operation burgee will run", () => {
  it("approve blue, decline green: blue 1, green 0, each answer mapped to its ledger record", async () => {
    resetApprovalsForTests(); resetFakeWorkflow(); resetWagCacheForTests();
    const dir = mkdtempSync(join(tmpdir(), "burgee-interop-display-"));
    const ledgerPath = join(dir, "ledger.jsonl");
    const ledger = openLedger({ path: ledgerPath, keyFile: join(dir, "ledger.key"), alg: "Ed25519", version: "test" });
    const inproc = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = (init.method ?? "GET").toUpperCase();
      const body = typeof init.body === "string" ? init.body : undefined;
      if (url.origin === AS && url.pathname === "/token" && method === "POST") {
        const form = new URLSearchParams(body);
        return form.get("assertion") === GRANT ? Response.json({ access_token: ACCESS_TOKEN, token_type: "Bearer", expires_in: 300 }) : Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      if (url.origin === VIEWER && url.pathname === "/api/approvals") {
        const req = new Request(url, { method, headers: init.headers, ...(body ? { body } : {}) });
        return method === "POST" ? approvalsRoute.POST(req) : approvalsRoute.GET(req);
      }
      if (url.origin === VIEWER && url.pathname === "/api/approvals/resolve") return resolveRoute.POST(new Request(url, { method, headers: init.headers, body }));
      if (url.origin === VIEWER && url.pathname.startsWith("/api/approvals/")) {
        return runRoute.GET(new Request(url, { headers: init.headers }), { params: Promise.resolve({ runId: url.pathname.slice("/api/approvals/".length) }) });
      }
      blockedNetwork++;
      throw new Error(`no such in-process route: ${method} ${url.href}`);
    }) as typeof fetch;
    const config = parseConfig({ approvals: { url: APPROVALS_URL, timeoutMs: 5000, display: true }, wag: { tokenEndpoint: TOKEN_URL } });
    const wag = wagClient(
      { tokenEndpoint: config.wag!.tokenEndpoint, resource: wagResourceOf(config)!, assertionEnv: config.wag!.assertionEnv, timeoutMs: config.wag!.timeoutMs },
      { env: { BURGEE_WAG_ASSERTION: GRANT }, fetchImpl: inproc, salt: "interop-salt" },
    );
    const pending: string[] = [];
    const reviews: Array<{ id: string; record: any; choice: string }> = [];
    const reviewer = async (id: string) => {
      const listed = (await (await inproc(APPROVALS_URL, { headers: { authorization: `Bearer ${REVIEWER_TOKEN}` } })).json()) as { approvals: any[] };
      const record = listed.approvals.find((a) => a.id === id);
      const choice = String(record?.display?.text ?? "").includes("mock-out/blue") ? "allow_once" : "reject";
      reviews.push({ id, record, choice });
      await inproc(`${VIEWER}/api/approvals/resolve`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${REVIEWER_TOKEN}` }, body: JSON.stringify({ id, outcome: choice }) });
    };
    const handler = remoteApprovalHandler(config.approvals!.url, config.approvals!.timeoutMs, inproc, {
      withReviewer: true, token: () => wag.accessToken(), pollMs: 25,
      onPending: (id) => { pending.push(id); setTimeout(() => void reviewer(id), 30); },
    });
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream as any, agent.stream as any, {
      config, personAvailable: false, cwd: "/work/interop", realpath: (p) => p,
      agent: () => wag.agent(), approvalHandler: handler, approvalDisplay: config.approvals!.display === true, ledger,
    });
    const runs: string[] = [];
    const inputOf = (label: string) => ({ command: `rm -rf mock-out/${label}`, label });
    for (const [id, label] of [[1, "blue"], [2, "green"]] as const) {
      await agent.send({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S-display", toolCall: { toolCallId: `call-${label}-1`, kind: "execute", name: "mock-action", title: `mock-action(label="${label}")`, rawInput: inputOf(label) }, options: OPTS } });
      const res = await agent.until((x) => x.id === id && !("method" in x), 10_000);
      if (res.result?.outcome?.outcome === "selected" && res.result.outcome.optionId === "allow_once") runs.push(label);
    }
    await agent.close(); await editor.close(); await done;
    const text = readFileSync(ledgerPath, "utf8");
    const decisions = text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>).filter((r) => r.type === undefined || r.type === "decision");

    expect(runs).toEqual(["blue"]);
    expect(reviews.map((r) => r.choice)).toEqual(["allow_once", "reject"]);
    expect(reviews[0]!.record.prompt).toContain("Operation: Runs: `rm -rf mock-out/blue`. Rule: signal.delete_in_workspace.");
    expect(reviews[1]!.record.prompt).toContain("Operation: Runs: `rm -rf mock-out/green`. Rule: signal.delete_in_workspace.");
    for (const [i, label, answer] of [[0, "blue", "allow_once"], [1, "green", "reject"]] as const) {
      const rv = reviews[i]!;
      const hits = decisions.filter((d) => d.approval === rv.id && tagOf(d.paramsHash) === rv.record.display.paramsTag && d.displayHash === rv.record.display.hash);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ approver: "reviewer", personAnswer: answer, reviewer: reviewerLabel(), paramsHash: ledger.hashParams!(inputOf(label)), displayHash: ledger.hashParams!({ burgeeApprovalDisplay: rv.record.display.text }) });
    }
    expect(pending).toEqual(reviews.map((r) => r.id));
    expect(text).not.toContain("mock-out/");
    expect(verifyLedger(text).ok).toBe(true);
  });
});
