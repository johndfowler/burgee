/* Limits on open approvals, and what a second answer is told (2026-12-25, from the 1.4.0 release scan). No Workflow runtime:
   the run is a stub. */
import { beforeEach, describe, expect, it } from "vitest";
import { ApprovalNotFoundError, createTier2Approval, listPendingApprovals, MAX_OPEN_PER_AGENT, resetApprovalsForTests, resolveTier2Approval, TooManyApprovalsError } from "../lib/approval-store.js";

const BODY = { sessionId: "s1", tool: "shell", kind: "execute", tier: 2, signals: ["delete_in_workspace"], cost: 10, spent: 10, cap: 100 };
const agent = (id: string) => ({ id }) as Parameters<typeof createTier2Approval>[2];
let runs = 0;
const start = async () => ({ runId: `run_${++runs}` });
const create = (a?: string) => createTier2Approval(BODY, start, a ? agent(a) : undefined);

beforeEach(() => { resetApprovalsForTests(); runs = 0; });

describe("open approvals", () => {
  it("one agent cannot open more than its share, and starts no run past it; another agent still can", async () => {
    for (let i = 0; i < MAX_OPEN_PER_AGENT; i++) await create("a");
    await expect(create("a")).rejects.toBeInstanceOf(TooManyApprovalsError);
    expect(runs).toBe(MAX_OPEN_PER_AGENT);
    await create("b");
    await create();
    expect(listPendingApprovals()).toHaveLength(MAX_OPEN_PER_AGENT + 2);
  });
  it("an answered request makes room", async () => {
    const first = await create("a");
    for (let i = 1; i < MAX_OPEN_PER_AGENT; i++) await create("a");
    await resolveTier2Approval({ id: first.id, outcome: "reject" }, async () => undefined);
    await expect(create("a")).resolves.toBeDefined();
  });
  it("a second answer is refused, not shown as the decision", async () => {
    const { id } = await create();
    let resumed = 0;
    const resume = async () => { resumed++; };
    expect((await resolveTier2Approval({ id, outcome: "allow_once" }, resume)).outcome).toBe("allow_once");
    await expect(resolveTier2Approval({ id, outcome: "reject" }, resume)).rejects.toBeInstanceOf(ApprovalNotFoundError);
    expect(resumed).toBe(1);
  });
});
