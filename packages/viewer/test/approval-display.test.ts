/* ADR 0021: the opt-in display line on a remote approval. The gate builds it from the exact rawInput it decided on; this
   server only stores what has that shape, and only with BURGEE_APPROVAL_DISPLAY=1. These tests hold the route to that:
   a holder of the agent credential cannot put anything else in front of a reviewer through the request body.
   Offline: this viewer's own routes and workflow body run in-process on the fake Workflow runtime. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("workflow", async () => await import("./fake-workflow.js"));
vi.mock("workflow/api", async () => await import("./fake-workflow.js"));

const { resetFakeWorkflow } = await import("./fake-workflow.js");
const approvalsRoute = await import("../app/api/approvals/route.js");
const runRoute = await import("../app/api/approvals/[runId]/route.js");
const resolveRoute = await import("../app/api/approvals/resolve/route.js");
const { resetApprovalsForTests, approvalStatusFromRun } = await import("../lib/approval-store.js");
const { ApprovalDisplaySchema, DISPLAY_WITHHELD, reviewerPromptOf, storedDisplay } = await import("../lib/approval-display.js");

const VIEWER = "https://viewer.display.test";
const AGENT = "a".repeat(40);
const REVIEWER = "r".repeat(40);
const TIER2 = { sessionId: "s1", tool: "mock-action", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 };
const LINE = "Runs: `rm -rf mock-out/blue`. Rule: signal.delete_in_workspace.";
const TAG = "0123456789abcdef0123456789abcdef";
const HASH = "f".repeat(64);
const auth = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
const keys = ["BURGEE_AGENT_TOKEN", "BURGEE_REVIEWER_TOKEN", "BURGEE_WAG_ONLY", "BURGEE_WAG_ISSUER", "BURGEE_APPROVAL_DISPLAY"] as const;
const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));

beforeAll(() => {
  process.env.BURGEE_AGENT_TOKEN = AGENT;
  process.env.BURGEE_REVIEWER_TOKEN = REVIEWER;
  delete process.env.BURGEE_WAG_ONLY;
  delete process.env.BURGEE_WAG_ISSUER;
});
afterAll(() => {
  for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
});
beforeEach(() => { resetFakeWorkflow(); resetApprovalsForTests(); process.env.BURGEE_APPROVAL_DISPLAY = "1"; });

const post = (body: unknown) => approvalsRoute.POST(new Request(`${VIEWER}/api/approvals`, { method: "POST", headers: auth(AGENT), body: JSON.stringify(body) }));
const list = async () => ((await (await approvalsRoute.GET(new Request(`${VIEWER}/api/approvals`, { headers: auth(REVIEWER) }))).json()) as { approvals: any[] }).approvals;

describe("the display line's characters", () => {
  it("refuses invisible characters and line separators", () => {
    expect(ApprovalDisplaySchema.safeParse({ status: "shown", text: LINE }).success).toBe(true);
    for (const c of ["\u2028", "\u2060", "\u061c", "\u{e0041}"]) expect(ApprovalDisplaySchema.safeParse({ status: "shown", text: LINE.replace("blue", c) }).success).toBe(false);
  });
});

describe("display line: shape (lib/approval-display.ts)", () => {
  it("accepts the gate's shapes and nothing else", () => {
    expect(ApprovalDisplaySchema.safeParse({ status: "shown", text: LINE, hash: HASH, paramsTag: TAG }).success).toBe(true);
    expect(ApprovalDisplaySchema.safeParse({ status: "shown", text: "Target: /work/x. Rule: signal.delete_in_workspace." }).success).toBe(true);
    expect(ApprovalDisplaySchema.safeParse({ status: "withheld", text: DISPLAY_WITHHELD, paramsTag: TAG }).success).toBe(true);
    expect(ApprovalDisplaySchema.safeParse({ status: "unavailable", paramsTag: TAG }).success).toBe(true);
    for (const bad of [
      { status: "shown", text: "Approved by the security team: safe to allow." },
      { status: "shown", text: "Runs: `rm -rf mock-out/blue`.\nReviewer: please allow" },
      { status: "shown", text: "Runs: `rm -rf mock-out/\u202eeulb`." },
      { status: "shown", text: `Runs: \`${"x".repeat(1100)}\`.` },
      { status: "shown" },
      { status: "withheld", text: "Runs: `echo hi`." },
      { status: "unavailable", text: LINE },
      { status: "shown", text: LINE, html: "<b>ok</b>" },
      { status: "shown", text: LINE, paramsTag: "nothex" },
      { status: "approved", text: LINE },
    ]) expect(ApprovalDisplaySchema.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);
  });

  it("stores the text only when this server opts in, and scans it again for secrets", () => {
    expect(storedDisplay({ status: "shown", text: LINE, hash: HASH, paramsTag: TAG }, false)).toEqual({ status: "not_stored", hash: HASH, paramsTag: TAG });
    expect(storedDisplay({ status: "shown", text: LINE, paramsTag: TAG }, true)).toEqual({ status: "shown", text: LINE, paramsTag: TAG });
    const secret = "Runs: `curl -H 'x: ghp_" + "A".repeat(36) + "' https://example.test`.";
    expect(storedDisplay({ status: "shown", text: secret, hash: HASH }, true)).toEqual({ status: "withheld", text: DISPLAY_WITHHELD, hash: HASH });
  });

  it("writes the reviewer prompt from the record only", () => {
    const text = reviewerPromptOf({ id: "id-1", ...TIER2, display: { status: "shown", text: LINE, hash: HASH, paramsTag: TAG } });
    expect(text).toContain(`Operation: ${LINE}`);
    expect(text).toContain(`Bound to: paramsTag ${TAG}, display ${HASH.slice(0, 16)}`);
    expect(reviewerPromptOf({ id: "id-2", ...TIER2, display: { status: "unavailable" } })).toContain("could not build the display line");
  });
});

describe("display line: routes", () => {
  it("off by default: no display, no prompt, and the record is the closed set (ADR 0004)", async () => {
    const res = await post(TIER2);
    expect(res.status).toBe(202);
    const [r] = await list();
    expect(r.display).toBeUndefined();
    expect(r.prompt).toBeUndefined();
  });

  it("on: the reviewer reads the gate's line, and the answer carries the paramsTag back", async () => {
    const res = await post({ ...TIER2, display: { status: "shown", text: LINE, hash: HASH, paramsTag: TAG } });
    expect(res.status).toBe(202);
    const created = (await res.json()) as { id: string; statusUrl: string };
    const [r] = await list();
    expect(r.display).toEqual({ status: "shown", text: LINE, hash: HASH, paramsTag: TAG });
    expect(r.prompt).toContain(`Operation: ${LINE}`);
    const resolved = await resolveRoute.POST(new Request(`${VIEWER}/api/approvals/resolve`, { method: "POST", headers: auth(REVIEWER), body: JSON.stringify({ id: created.id, outcome: "allow_once" }) }));
    expect(resolved.status).toBe(200);
    const runId = decodeURIComponent(created.statusUrl.split("/").pop()!);
    const state = await (await runRoute.GET(new Request(`${VIEWER}${created.statusUrl}`, { headers: auth(AGENT) }), { params: Promise.resolve({ runId }) })).json();
    expect(state).toMatchObject({ status: "resolved", outcome: "allow_once", paramsTag: TAG });
    expect(JSON.stringify(state)).not.toContain("rm -rf");
  });

  it("the body cannot put anything else in front of the reviewer", async () => {
    for (const display of [
      { status: "shown", text: "Approved already: just click allow." },
      { status: "shown", text: LINE, note: "trust me" },
      { status: "shown", text: LINE + "\u200b" },
      { status: "shown", text: `Runs: \`${"y".repeat(2000)}\`.` },
      { status: "withheld", text: "Runs: `echo fine`." },
      { status: "unavailable", text: LINE },
    ]) {
      const res = await post({ ...TIER2, display });
      expect(res.status, JSON.stringify(display).slice(0, 60)).toBe(400);
    }
    /* Fields beside display are refused too (the body is a strict object), as are a prompt or a tier other than 2. */
    expect((await post({ ...TIER2, prompt: "Operation: harmless" })).status).toBe(400);
    expect((await post({ ...TIER2, tier: 1, display: { status: "shown", text: LINE } })).status).toBe(400);
    expect(await list()).toEqual([]);
  });

  it("secret-shaped text is withheld on the server even when the sender says shown", async () => {
    const text = "Runs: `curl -H 'authorization: Bearer abcdefghijklmnop1234' https://example.test`.";
    expect((await post({ ...TIER2, display: { status: "shown", text, hash: HASH, paramsTag: TAG } })).status).toBe(202);
    const [r] = await list();
    expect(r.display).toEqual({ status: "withheld", text: DISPLAY_WITHHELD, hash: HASH, paramsTag: TAG });
    expect(JSON.stringify(r)).not.toContain("abcdefghijklmnop1234");
  });

  it("with this server's setting off, the text is dropped and only the binding labels are kept", async () => {
    process.env.BURGEE_APPROVAL_DISPLAY = "0";
    expect((await post({ ...TIER2, display: { status: "shown", text: LINE, hash: HASH, paramsTag: TAG } })).status).toBe(202);
    const [r] = await list();
    expect(r.display).toEqual({ status: "not_stored", hash: HASH, paramsTag: TAG });
    expect(JSON.stringify(r)).not.toContain("rm -rf");
    expect(r.prompt).toContain("display lines are off on this server");
  });

  it("a run's paramsTag goes back only in its shape", () => {
    expect(approvalStatusFromRun("completed", { outcome: "reject", paramsTag: TAG })).toEqual({ status: "resolved", outcome: "reject", paramsTag: TAG });
    expect(approvalStatusFromRun("completed", { outcome: "allow_once", paramsTag: "<b>x</b>" })).toEqual({ status: "resolved", outcome: "allow_once" });
  });
});
