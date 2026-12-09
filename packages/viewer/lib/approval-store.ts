import { resumeHook, start } from "workflow/api";
import { z } from "zod";
import { issueApprovalCredential, verifyApprovalCredential } from "./connect";
import { recordMetric } from "./metrics";
import {
  resolveTier2Policy,
} from "./approval-policy";
import {
  tier2ApprovalWorkflow,
  type Tier2ApprovalOutcome,
} from "@/workflows/approval";

const SafeLabel = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

export const ApprovalCreateSchema = z.strictObject({
  sessionId: SafeLabel,
  tool: SafeLabel,
  kind: SafeLabel,
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  signals: z.array(SafeLabel).max(32),
  cost: z.number().int().min(0),
  spent: z.number().int().min(0),
  cap: z.number().int().min(0),
  connectSubject: SafeLabel.optional(),
});

export const ApprovalResolveSchema = z.strictObject({
  hookToken: z.string().min(4).max(128),
  outcome: z.enum(["allow_once", "allow_always", "reject", "cancelled"]),
  responder: SafeLabel.optional(),
  credential: z.string().optional(),
});

export type PendingApprovalRecord = {
  hookToken: string;
  runId: string;
  sessionId: string;
  tool: string;
  kind: string;
  tier: 2;
  signals: string[];
  cost: number;
  spent: number;
  cap: number;
  credentialSource: "vercel_connect" | "hmac_session";
  expiresAt: string;
  status: "pending" | "resolved";
  result?: Tier2ApprovalOutcome;
  createdAt: string;
};

const globalApprovals = globalThis as typeof globalThis & {
  __burgeeApprovals?: Map<string, PendingApprovalRecord>;
};

const approvalMap: Map<string, PendingApprovalRecord> = (globalApprovals.__burgeeApprovals ??= new Map());

export async function createTier2Approval(raw: unknown): Promise<
  | { immediate: Tier2ApprovalOutcome; record?: undefined }
  | { immediate?: undefined; record: PendingApprovalRecord; approvalCredential: string }
> {
  const input = ApprovalCreateSchema.parse(raw);

  /* Tier 3 never creates a human approval request — fails closed immediately. */
  if (input.tier === 3) {
    return {
      immediate: {
        outcome: "reject",
        rawOutcome: "reject",
        downgraded: false,
        resolvedAt: new Date().toISOString(),
      },
    };
  }

  /* Tier 1 never needs human approval — runs automatically. */
  if (input.tier === 1) {
    return {
      immediate: {
        outcome: "allow_once",
        rawOutcome: "allow_once",
        downgraded: false,
        resolvedAt: new Date().toISOString(),
      },
    };
  }

  const hookToken = `burgee:${input.sessionId}:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
  let runId = `local-${Date.now()}`;

  try {
    const run = await start(tier2ApprovalWorkflow, [
      {
        hookToken,
        sessionId: input.sessionId,
        tool: input.tool,
        kind: input.kind,
        tier: 2,
        signals: input.signals as any,
        cost: input.cost,
        spent: input.spent,
        cap: input.cap,
      },
    ]);
    runId = run.runId;
  } catch {
    /* When running standalone unit tests outside Next/Workflow build transforms, track state in memory. */
  }

  const cred = await issueApprovalCredential({
    sessionId: input.sessionId,
    hookToken,
    connectSubject: input.connectSubject,
  });

  const record: PendingApprovalRecord = {
    hookToken,
    runId,
    sessionId: input.sessionId,
    tool: input.tool,
    kind: input.kind,
    tier: 2,
    signals: [...input.signals],
    cost: input.cost,
    spent: input.spent,
    cap: input.cap,
    credentialSource: cred.source,
    expiresAt: cred.expiresAt,
    status: "pending",
    createdAt: new Date().toISOString(),
  };
  approvalMap.set(hookToken, record);
  recordMetric("burgee.approval.created", 1, { tool: input.tool, source: cred.source });

  return { record, approvalCredential: cred.token };
}

export async function resolveTier2Approval(raw: unknown): Promise<{
  ok: true;
  record: PendingApprovalRecord;
  outcome: Tier2ApprovalOutcome;
}> {
  const input = ApprovalResolveSchema.parse(raw);
  const existing = approvalMap.get(input.hookToken);

  if (existing && input.credential && existing.credentialSource === "hmac_session") {
    const valid = verifyApprovalCredential({
      credential: input.credential,
      sessionId: existing.sessionId,
      hookToken: existing.hookToken,
    });
    if (!valid) {
      throw new Error("Invalid approval credential for this session.");
    }
  }

  let resumedRun = false;
  try {
    await resumeHook(input.hookToken, {
      outcome: input.outcome,
      responder: input.responder,
    });
    resumedRun = true;
  } catch {
    /* Hook may have already completed or run in test memory mode. */
  }

  const resolvedPolicy = resolveTier2Policy(input.outcome, "downgrade_to_once");
  const outcome: Tier2ApprovalOutcome = {
    outcome: resolvedPolicy.outcome,
    rawOutcome: input.outcome,
    downgraded: resolvedPolicy.downgraded,
    responder: input.responder,
    resolvedAt: new Date().toISOString(),
  };

  const updated: PendingApprovalRecord = existing
    ? { ...existing, status: "resolved", result: outcome }
    : {
        hookToken: input.hookToken,
        runId: resumedRun ? "resumed" : "unknown",
        sessionId: "unknown",
        tool: "unknown",
        kind: "execute",
        tier: 2,
        signals: [],
        cost: 10,
        spent: 10,
        cap: 100,
        credentialSource: "hmac_session",
        expiresAt: new Date(Date.now() + 3600_000).toISOString(),
        status: "resolved",
        result: outcome,
        createdAt: new Date().toISOString(),
      };
  approvalMap.set(input.hookToken, updated);
  recordMetric("burgee.approval.resolved", 1, { outcome: outcome.outcome });

  return { ok: true, record: updated, outcome };
}

export function getTier2Approval(hookToken: string): PendingApprovalRecord | undefined {
  return approvalMap.get(hookToken);
}

export function listTier2Approvals(): PendingApprovalRecord[] {
  return Array.from(approvalMap.values()).slice(-50).reverse();
}
