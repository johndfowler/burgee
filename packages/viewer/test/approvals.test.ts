import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { configuredSecret, requireRole } from "../lib/access.js";
import { approvalHookToken, resolveTier2Policy } from "../lib/approval-policy.js";
import {
  approvalStatusFromRun,
  ApprovalNotFoundError,
  createTier2Approval,
  listPendingApprovals,
  resetApprovalsForTests,
  resolveTier2Approval,
} from "../lib/approval-store.js";

const AGENT = "a".repeat(40);
const REVIEWER = "r".repeat(40);
const TIER2 = {
  sessionId: "s1",
  tool: "shell",
  kind: "execute",
  tier: 2,
  signals: ["delete_in_workspace"],
  cost: 10,
  spent: 10,
  cap: 100,
};

const withAuth = (token: string, init: RequestInit = {}) => ({
  ...init,
  headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` },
});

describe("approval access tokens", () => {
  it("stays closed when a token is unset, short, or the two tokens are equal", () => {
    expect(configuredSecret("agent", {})).toBeUndefined();
    expect(configuredSecret("reviewer", { BURGEE_REVIEWER_TOKEN: "short" })).toBeUndefined();
    expect(configuredSecret("agent", { BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: AGENT })).toBeUndefined();
    expect(configuredSecret("reviewer", { BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: AGENT })).toBeUndefined();
    expect(configuredSecret("agent", { BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: REVIEWER })).toBe(AGENT);
  });

  it("answers 503 when off, 401 on a missing or wrong token, and lets the right role through", () => {
    const env = { BURGEE_AGENT_TOKEN: AGENT, BURGEE_REVIEWER_TOKEN: REVIEWER };
    const req = (token?: string) => new Request("http://x/", token ? withAuth(token) : {});
    expect(requireRole(req(REVIEWER), "reviewer", {})?.status).toBe(503);
    expect(requireRole(req(), "reviewer", env)?.status).toBe(401);
    expect(requireRole(req(AGENT), "reviewer", env)?.status).toBe(401);
    expect(requireRole(req(REVIEWER), "agent", env)?.status).toBe(401);
    expect(requireRole(req(REVIEWER), "reviewer", env)).toBeUndefined();
    expect(requireRole(req(AGENT), "agent", env)).toBeUndefined();
  });
});

describe("approval store", () => {
  beforeEach(() => resetApprovalsForTests());

  it("never grants allow always and rejects on timeout", () => {
    expect(resolveTier2Policy("timeout")).toEqual({ outcome: "reject", downgraded: false });
    expect(resolveTier2Policy("allow_always")).toEqual({ outcome: "allow_once", downgraded: true });
    expect(resolveTier2Policy("reject")).toEqual({ outcome: "reject", downgraded: false });
  });

  it("only takes tier 2, and fails when the Workflow cannot start", async () => {
    const start = async () => ({ runId: "wrun_1" });
    for (const tier of [1, 3]) {
      await expect(createTier2Approval({ ...TIER2, tier }, start)).rejects.toThrow();
    }
    await expect(createTier2Approval({ ...TIER2, command: "rm -rf /" }, start)).rejects.toThrow();
    await expect(
      createTier2Approval(TIER2, async () => {
        throw new Error("no workflow runtime");
      }),
    ).rejects.toThrow("no workflow runtime");
    expect(listPendingApprovals()).toHaveLength(0);
  });

  it("resumes the hook for a real request, lists no hook tokens, and invents nothing for unknown ids", async () => {
    const created = await createTier2Approval(TIER2, async () => ({ runId: "wrun_2" }));
    const listed = listPendingApprovals();
    expect(listed.map((r) => r.id)).toEqual([created.id]);
    expect(JSON.stringify(listed)).not.toContain("burgee-approval:");
    expect(JSON.stringify(listed)).not.toContain("wrun_2");

    const resumed: string[] = [];
    const res = await resolveTier2Approval({ id: created.id, outcome: "allow_always", responder: "rev-1" }, async (token) => {
      resumed.push(token);
    });
    expect(resumed).toEqual([approvalHookToken(created.id)]);
    expect(res).toEqual({ id: created.id, outcome: "allow_once", downgraded: true });
    expect(listPendingApprovals()).toHaveLength(0);

    await expect(
      resolveTier2Approval({ id: "00000000-0000-4000-8000-000000000000", outcome: "allow_once" }, async () => {
        throw new Error("hook not found");
      }),
    ).rejects.toBeInstanceOf(ApprovalNotFoundError);
    expect(listPendingApprovals()).toHaveLength(0);
  });

  it("maps Workflow run states to pending or a final outcome, failing closed", () => {
    expect(approvalStatusFromRun("running", undefined)).toEqual({ status: "pending" });
    expect(approvalStatusFromRun("pending", undefined)).toEqual({ status: "pending" });
    expect(approvalStatusFromRun("completed", { outcome: "allow_once" })).toEqual({ status: "resolved", outcome: "allow_once" });
    expect(approvalStatusFromRun("completed", { outcome: "allow_always" })).toEqual({ status: "resolved", outcome: "reject" });
    expect(approvalStatusFromRun("completed", undefined)).toEqual({ status: "resolved", outcome: "reject" });
    expect(approvalStatusFromRun("failed", undefined)).toEqual({ status: "resolved", outcome: "reject" });
    expect(approvalStatusFromRun("cancelled", undefined)).toEqual({ status: "resolved", outcome: "reject" });
  });
});

describe("approval and decision routes", () => {
  const saved = { agent: process.env.BURGEE_AGENT_TOKEN, reviewer: process.env.BURGEE_REVIEWER_TOKEN };
  const restore = (k: string, v: string | undefined) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
  beforeEach(() => {
    delete process.env.BURGEE_AGENT_TOKEN;
    delete process.env.BURGEE_REVIEWER_TOKEN;
  });
  afterEach(() => {
    restore("BURGEE_AGENT_TOKEN", saved.agent);
    restore("BURGEE_REVIEWER_TOKEN", saved.reviewer);
  });

  it("keeps every approval route and POST /api/decisions closed when no tokens are set", async () => {
    const approvals = await import("../app/api/approvals/route.js");
    const resolve = await import("../app/api/approvals/resolve/route.js");
    const decisions = await import("../app/api/decisions/route.js");
    const body = JSON.stringify(TIER2);
    expect((await approvals.GET(new Request("http://x/api/approvals"))).status).toBe(503);
    expect((await approvals.POST(new Request("http://x/api/approvals", { method: "POST", body }))).status).toBe(503);
    expect((await resolve.POST(new Request("http://x/api/approvals/resolve", { method: "POST", body: "{}" }))).status).toBe(503);
    expect((await decisions.POST(new Request("http://x/api/decisions", { method: "POST", body: "{}" }))).status).toBe(503);
    expect((await decisions.GET()).status).toBe(200);
  });

  it("refuses the wrong role and fails closed when the Workflow runtime is missing", async () => {
    process.env.BURGEE_AGENT_TOKEN = AGENT;
    process.env.BURGEE_REVIEWER_TOKEN = REVIEWER;
    const approvals = await import("../app/api/approvals/route.js");
    const resolve = await import("../app/api/approvals/resolve/route.js");
    const body = JSON.stringify(TIER2);

    expect((await approvals.GET(new Request("http://x/api/approvals", withAuth(AGENT)))).status).toBe(401);
    expect((await approvals.POST(new Request("http://x/api/approvals", withAuth(REVIEWER, { method: "POST", body })))).status).toBe(401);
    expect(
      (await resolve.POST(
        new Request("http://x/api/approvals/resolve", withAuth(AGENT, {
          method: "POST",
          body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000000", outcome: "allow_once" }),
        })),
      )).status,
    ).toBe(401);

    /* Outside a Workflow-enabled build, start() cannot run: the request fails and nothing is listed. */
    const created = await approvals.POST(new Request("http://x/api/approvals", withAuth(AGENT, { method: "POST", body })));
    expect([400, 503]).toContain(created.status);
    expect(created.status).not.toBe(202);
    const listed = await approvals.GET(new Request("http://x/api/approvals", withAuth(REVIEWER)));
    expect(listed.status).toBe(200);
    expect(JSON.stringify(await listed.json())).not.toContain("burgee-approval:");
  });

  it("accepts a valid event once from the gate and rejects free text", async () => {
    process.env.BURGEE_AGENT_TOKEN = AGENT;
    process.env.BURGEE_REVIEWER_TOKEN = REVIEWER;
    const decisions = await import("../app/api/decisions/route.js");
    const event = {
      type: "decision",
      sessionId: "route-test",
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
    };
    const before = ((await (await decisions.GET()).json()) as { live: unknown[] }).live.length;
    const ok = await decisions.POST(new Request("http://x/api/decisions", withAuth(AGENT, { method: "POST", body: JSON.stringify(event) })));
    expect(ok.status).toBe(201);
    const after = ((await (await decisions.GET()).json()) as { live: unknown[] }).live.length;
    expect(after - before).toBe(1);

    const bad = await decisions.POST(
      new Request("http://x/api/decisions", withAuth(AGENT, { method: "POST", body: JSON.stringify({ ...event, command: "cat .env" }) })),
    );
    expect(bad.status).toBe(400);
  });
});
