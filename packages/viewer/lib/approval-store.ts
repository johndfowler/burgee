import { randomUUID } from "node:crypto";
import { z } from "zod";
import { approvalHookToken, resolveTier2Policy } from "./approval-policy";
import { ApprovalDisplaySchema, reviewerPromptOf, storedDisplay, type ReviewerDisplay } from "./approval-display";
import { recordMetric } from "./metrics";
import type { VerifiedAgent } from "./wag";
import type { Tier2ApprovalInput, Tier2ApprovalOutcome, Tier2ResumePayload } from "@/workflows/approval";

const SafeLabel = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

/* Only tier 2 goes to a person. Tier 1 and tier 3 are decided by the gate itself and are refused here. */
export const ApprovalCreateSchema = z.strictObject({
  sessionId: SafeLabel,
  tool: SafeLabel,
  kind: SafeLabel,
  tier: z.literal(2),
  signals: z.array(SafeLabel).max(32),
  cost: z.number().int().min(0),
  spent: z.number().int().min(0),
  cap: z.number().int().min(0),
  /* ADR 0021, opt-in: the display line the gate built for the operation it will answer, with its binding labels. */
  display: ApprovalDisplaySchema.optional(),
});

/* #242: a reviewer label is 16 hex characters (lib/access.ts reviewerLabel). No name or other text fits. */
export const REVIEWER_LABEL = /^[0-9a-f]{16}$/;

export const ApprovalIdSchema = z.string().uuid();
export const RunIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export const ApprovalResolveSchema = z.strictObject({
  id: ApprovalIdSchema,
  outcome: z.enum(["allow_once", "allow_always", "reject", "cancelled"]),
  responder: SafeLabel.optional(),
});

/* What a reviewer sees in the list. No hook token, no run id: answering still needs the reviewer token. */
export type PendingApproval = {
  id: string;
  sessionId: string;
  tool: string;
  kind: string;
  signals: string[];
  cost: number;
  spent: number;
  cap: number;
  createdAt: string;
  status: "pending" | "answered";
  outcome?: Tier2ApprovalOutcome["outcome"];
  /* Which agent asked, from a verified WAG access token. Absent with the static agent token. */
  agent?: VerifiedAgent;
  /* ADR 0021: present only when the gate sent a display line. Its text is kept only with BURGEE_APPROVAL_DISPLAY=1. */
  display?: ReviewerDisplay;
  /* The approval in plain text as the reviewer reads it; only on records with a display. */
  prompt?: string;
};

export type StartRun = (input: Tier2ApprovalInput) => Promise<{ runId: string }>;
export type ResumeRun = (token: string, payload: Tier2ResumePayload) => Promise<unknown>;

/* Best-effort list of recent requests for reviewers. It lives in one server instance's memory,
   so a reviewer may not see a request created on another instance; the gate also prints the
   approval id when it waits, and answering works from any instance because the Workflow is durable. */
const globalApprovals = globalThis as typeof globalThis & {
  __burgeeApprovals?: Map<string, PendingApproval>;
};
const approvals: Map<string, PendingApproval> = (globalApprovals.__burgeeApprovals ??= new Map());
const MAX_APPROVALS = 100;
/* Each open request holds a durable run, and the reviewer's list has room for MAX_APPROVALS. One agent credential may have
   this many open at once, so it cannot run up the bill or push another agent's request off the list. Counted in this
   server instance's memory, like the list itself. A request nobody answered stops counting when its run has timed out. */
export const MAX_OPEN_PER_AGENT = 25;
const OPEN_MS = 4 * 60 * 60 * 1000;
const isOpen = (r: PendingApproval) => r.status === "pending" && Date.now() - Date.parse(r.createdAt) < OPEN_MS;
export class TooManyApprovalsError extends Error {}

export async function createTier2Approval(
  raw: unknown,
  startRun: StartRun,
  agent?: VerifiedAgent,
  options: { display?: boolean } = {},
): Promise<{ id: string; runId: string; record: PendingApproval }> {
  const input = ApprovalCreateSchema.parse(raw);
  if ([...approvals.values()].filter((r) => isOpen(r) && r.agent?.id === agent?.id).length >= MAX_OPEN_PER_AGENT) throw new TooManyApprovalsError("Too many open approvals.");
  const id = randomUUID();
  const display = input.display ? storedDisplay(input.display, options.display === true) : undefined;
  /* No in-memory fallback: if the Workflow cannot start, the request fails and the gate rejects. */
  const { runId } = await startRun({
    approvalId: id,
    sessionId: input.sessionId,
    tool: input.tool,
    kind: input.kind,
    signals: [...input.signals],
    cost: input.cost,
    spent: input.spent,
    cap: input.cap,
    ...(agent ? { agent: agent.id } : {}),
    /* Labels only: the durable run never holds the display text. */
    ...(display?.paramsTag ? { paramsTag: display.paramsTag } : {}),
    ...(display?.hash ? { displayHash: display.hash } : {}),
  });

  const record: PendingApproval = {
    id,
    sessionId: input.sessionId,
    tool: input.tool,
    kind: input.kind,
    signals: [...input.signals],
    cost: input.cost,
    spent: input.spent,
    cap: input.cap,
    createdAt: new Date().toISOString(),
    status: "pending",
    ...(agent ? { agent } : {}),
    ...(display ? { display } : {}),
  };
  if (display) record.prompt = reviewerPromptOf(record);
  approvals.set(id, record);
  while (approvals.size > MAX_APPROVALS) {
    /* Answered and timed-out requests go first. */
    const oldest = [...approvals.values()].find((r) => !isOpen(r))?.id ?? approvals.keys().next().value;
    if (oldest === undefined) break;
    approvals.delete(oldest);
  }
  recordMetric("burgee.approval.created", 1, { tool: input.tool });
  return { id, runId, record };
}

/* Fixed public text for an unknown, answered, or timed-out approval id. Safe to return to the caller. */
export const APPROVAL_NOT_FOUND = "No open approval with that id.";

export class ApprovalNotFoundError extends Error {}

/* reviewer: the label of the reviewer credential the route checked (never from the body, which is a strict object). */
export async function resolveTier2Approval(
  raw: unknown,
  resumeRun: ResumeRun,
  reviewer?: string,
): Promise<{ id: string; outcome: Tier2ApprovalOutcome["outcome"]; downgraded: boolean }> {
  const input = ApprovalResolveSchema.parse(raw);
  const label = reviewer !== undefined && REVIEWER_LABEL.test(reviewer) ? reviewer : undefined;
  /* The run keeps the first answer, and takes a moment to close: a second one must not be shown as the decision. */
  if (approvals.get(input.id)?.status === "answered") throw new ApprovalNotFoundError(APPROVAL_NOT_FOUND);
  try {
    await resumeRun(approvalHookToken(input.id), { outcome: input.outcome, responder: input.responder, ...(label ? { reviewer: label } : {}) });
  } catch {
    /* Unknown id, already answered, or timed out. Never invent a record. */
    throw new ApprovalNotFoundError(APPROVAL_NOT_FOUND);
  }
  const policy = resolveTier2Policy(input.outcome);
  const existing = approvals.get(input.id);
  if (existing) approvals.set(input.id, { ...existing, status: "answered", outcome: policy.outcome });
  recordMetric("burgee.approval.resolved", 1, { outcome: policy.outcome });
  return { id: input.id, outcome: policy.outcome, downgraded: policy.downgraded };
}

export function listPendingApprovals(): PendingApproval[] {
  return Array.from(approvals.values())
    .filter((r) => r.status === "pending")
    .reverse();
}

/* Maps a Workflow run's state to what the gate needs: still waiting, or a final outcome. A reviewer's answer also names
   the reviewer label (#242), only in its 16-hex shape; a timeout or a failed run has none. */
export function approvalStatusFromRun(
  runStatus: string,
  returnValue: unknown,
): { status: "pending" } | { status: "resolved"; outcome: Tier2ApprovalOutcome["outcome"]; reviewer?: string; paramsTag?: string } {
  if (runStatus === "completed") {
    const ret = returnValue as { outcome?: unknown; reviewer?: unknown; paramsTag?: unknown } | undefined;
    /* ADR 0021: the run's paramsTag goes back to the gate, which requires it to match the one it sent. */
    const paramsTag = typeof ret?.paramsTag === "string" && /^[0-9a-f]{32}$/.test(ret.paramsTag) ? ret.paramsTag : undefined;
    const tag = paramsTag ? { paramsTag } : {};
    const outcome = ret?.outcome;
    if (outcome === "allow_once" || outcome === "reject" || outcome === "cancelled") {
      const reviewer = typeof ret?.reviewer === "string" && REVIEWER_LABEL.test(ret.reviewer) ? ret.reviewer : undefined;
      return { status: "resolved", outcome, ...(reviewer ? { reviewer } : {}), ...tag };
    }
    /* Anything unexpected, including a stray allow_always, is a rejection. */
    return { status: "resolved", outcome: "reject", ...tag };
  }
  if (runStatus === "pending" || runStatus === "running") {
    return { status: "pending" };
  }
  /* failed, cancelled, or unknown: fail closed. */
  return { status: "resolved", outcome: "reject" };
}

export function resetApprovalsForTests(): void {
  approvals.clear();
}
