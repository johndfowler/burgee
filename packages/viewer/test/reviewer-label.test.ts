/* #242: the viewer sends a reviewer label back with each answer, and the gate records it in the ledger.
   The label is derived from the reviewer credential the resolve route just checked (today the shared
   BURGEE_REVIEWER_TOKEN, so it names that credential, not a person): the first 16 hex characters of a domain-separated
   SHA-256. It is set on the server, never taken from a request body, and never the token or a name.
   Offline: this viewer's own routes and workflow body run in-process on the fake Workflow runtime. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openLedger, parseConfig, remoteApprovalHandler, runGate, verifyLedger } from "@johndfowler/burgee";

vi.mock("workflow", async () => await import("./fake-workflow.js"));
vi.mock("workflow/api", async () => await import("./fake-workflow.js"));

const { resetFakeWorkflow } = await import("./fake-workflow.js");
const approvalsRoute = await import("../app/api/approvals/route.js");
const runRoute = await import("../app/api/approvals/[runId]/route.js");
const resolveRoute = await import("../app/api/approvals/resolve/route.js");
const { resetApprovalsForTests, approvalStatusFromRun } = await import("../lib/approval-store.js");
const { reviewerLabel } = await import("../lib/access.js");

const VIEWER = "https://viewer.reviewer.test";
const AGENT = "a".repeat(40);
const REVIEWER = "r".repeat(40);
/* Computed here independently of lib/access.ts. */
const EXPECTED = createHash("sha256").update(`burgee reviewer v1\0${REVIEWER}`, "utf8").digest("hex").slice(0, 16);
const TIER2 = { sessionId: "s1", tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 };
const auth = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
const saved = { agent: process.env.BURGEE_AGENT_TOKEN, reviewer: process.env.BURGEE_REVIEWER_TOKEN, wagOnly: process.env.BURGEE_WAG_ONLY, wagIss: process.env.BURGEE_WAG_ISSUER };

beforeAll(() => {
  process.env.BURGEE_AGENT_TOKEN = AGENT;
  process.env.BURGEE_REVIEWER_TOKEN = REVIEWER;
  delete process.env.BURGEE_WAG_ONLY;
  delete process.env.BURGEE_WAG_ISSUER;
});
afterAll(() => {
  for (const [k, v] of [["BURGEE_AGENT_TOKEN", saved.agent], ["BURGEE_REVIEWER_TOKEN", saved.reviewer], ["BURGEE_WAG_ONLY", saved.wagOnly], ["BURGEE_WAG_ISSUER", saved.wagIss]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
beforeEach(() => { resetFakeWorkflow(); resetApprovalsForTests(); });

/* The viewer's routes, called as functions, behind a fetch the gate's client can use. Nothing reaches a network. */
const inproc = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const req = new Request(input, init);
  const path = new URL(req.url).pathname;
  if (path === "/api/approvals") return req.method === "POST" ? await approvalsRoute.POST(req) : await approvalsRoute.GET(req);
  if (path === "/api/approvals/resolve") return await resolveRoute.POST(req);
  const m = /^\/api\/approvals\/([^/]+)$/.exec(path);
  if (m) return await runRoute.GET(req, { params: Promise.resolve({ runId: m[1]! }) });
  return new Response("not found", { status: 404 });
}) as typeof fetch;

async function create(): Promise<{ id: string; statusUrl: string }> {
  const res = await inproc(`${VIEWER}/api/approvals`, { method: "POST", headers: auth(AGENT), body: JSON.stringify(TIER2) });
  expect(res.status).toBe(202);
  return (await res.json()) as { id: string; statusUrl: string };
}
const resolve = (body: object, token = REVIEWER) => inproc(`${VIEWER}/api/approvals/resolve`, { method: "POST", headers: auth(token), body: JSON.stringify(body) });
const status = async (statusUrl: string) => (await (await inproc(`${VIEWER}${statusUrl}`, { headers: auth(AGENT) })).json()) as Record<string, unknown>;

describe("the reviewer label", () => {
  it("is 16 hex characters from the reviewer token, never the token, and off when the reviewer routes are off", () => {
    expect(reviewerLabel({ BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: REVIEWER })).toBe(EXPECTED);
    expect(EXPECTED).toMatch(/^[0-9a-f]{16}$/);
    expect(EXPECTED).not.toContain("rrrr");
    /* Another token, another label: rotating the token changes it. */
    expect(reviewerLabel({ BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: "s".repeat(40) })).not.toBe(EXPECTED);
    expect(reviewerLabel({})).toBeUndefined();
    expect(reviewerLabel({ BURGEE_REVIEWER_TOKEN: "short" })).toBeUndefined();
    expect(reviewerLabel({ BURGEE_AGENT_TOKEN: REVIEWER, BURGEE_REVIEWER_TOKEN: REVIEWER })).toBeUndefined();
  });

  it("goes back to the gate with the reviewer's answer (allow and reject)", async () => {
    for (const outcome of ["allow_once", "reject"] as const) {
      const { id, statusUrl } = await create();
      expect(await status(statusUrl)).toEqual({ status: "pending" });
      expect((await resolve({ id, outcome })).status).toBe(200);
      expect(await status(statusUrl)).toEqual({ status: "resolved", outcome, reviewer: EXPECTED });
    }
  });

  it("cannot be set by the reviewer's request body, and the agent token cannot answer", async () => {
    const { id, statusUrl } = await create();
    expect((await resolve({ id, outcome: "allow_once", reviewer: "0000000000000000" })).status).toBe(400);
    expect((await resolve({ id, outcome: "allow_once" }, AGENT)).status).toBe(401);
    expect(await status(statusUrl)).toEqual({ status: "pending" });
  });

  it("is dropped from a run's result unless it has the 16-hex shape; a failed run has none", () => {
    expect(approvalStatusFromRun("completed", { outcome: "allow_once", reviewer: "alice" })).toEqual({ status: "resolved", outcome: "allow_once" });
    expect(approvalStatusFromRun("completed", { outcome: "allow_always", reviewer: EXPECTED })).toEqual({ status: "resolved", outcome: "reject" });
    expect(approvalStatusFromRun("failed", { outcome: "allow_once", reviewer: EXPECTED })).toEqual({ status: "resolved", outcome: "reject" });
  });

  it("end to end: the gate asks through the viewer, a reviewer answers, and the ledger records the label", async () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-viewer-reviewer-"));
    const path = join(dir, "d.jsonl");
    const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
    let pendingId = "";
    const approvalHandler = remoteApprovalHandler(`${VIEWER}/api/approvals`, 5000, inproc, { token: AGENT, pollMs: 5, withReviewer: true, onPending: (id) => { pendingId = id; } });
    const pipe = () => {
      const toGate = new TransformStream<any, any>(), fromGate = new TransformStream<any, any>();
      const out: any[] = [];
      void (async () => { for await (const m of fromGate.readable as any) out.push(m); })();
      const w = toGate.writable.getWriter();
      return { stream: { readable: toGate.readable, writable: fromGate.writable }, out, send: (m: unknown) => w.write(m), close: () => w.close() };
    };
    const editor = pipe(), agent = pipe();
    const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), personAvailable: false, cwd: "/work/demo", realpath: (p: string) => p, ledger, approvalHandler });
    await agent.send({ jsonrpc: "2.0", id: 1, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: "c1", kind: "execute", name: "shell", title: "rm -rf build", rawInput: { command: "rm -rf build" } }, options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }] } });
    for (let i = 0; i < 200 && !pendingId; i++) await new Promise((r) => setTimeout(r, 10));
    expect(pendingId).not.toBe("");
    expect((await resolve({ id: pendingId, outcome: "allow_once" })).status).toBe(200);
    const answered = () => agent.out.find((m) => m.id === 1 && !("method" in m));
    for (let i = 0; i < 400 && !answered(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(answered()?.result?.outcome?.optionId).toBe("allow_once");
    await agent.close(); await editor.close(); await done;
    const text = readFileSync(path, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const dec = text.trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>).find((r) => r.type === "decision");
    expect(dec).toMatchObject({ approver: "reviewer", reviewer: EXPECTED, personAnswer: "allow_once" });
    expect(text).not.toContain(REVIEWER);
  });
});
