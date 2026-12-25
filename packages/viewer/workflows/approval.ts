import { createHook, sleep } from "workflow";
import { approvalHookToken, resolveTier2Policy, type Tier2OutcomeValue } from "@/lib/approval-policy";

export type Tier2ApprovalInput = {
  approvalId: string;
  sessionId: string;
  tool: string;
  kind: string;
  signals: readonly string[];
  cost: number;
  spent: number;
  cap: number;
  /* The verified agent id from a WAG access token, when the gate used one. */
  agent?: string;
  /* ADR 0021: the binding labels of the display line the reviewer reads (never the text). */
  paramsTag?: string;
  displayHash?: string;
};

export type Tier2ResumePayload = {
  outcome: Tier2OutcomeValue;
  responder?: string;
  /* #242: the 16-hex label of the reviewer credential that answered, set by the resolve route. */
  reviewer?: string;
};

export type Tier2ApprovalOutcome = {
  outcome: Tier2OutcomeValue;
  rawOutcome: Tier2OutcomeValue | "timeout";
  downgraded: boolean;
  responder?: string;
  reviewer?: string;
  /* ADR 0021: echoed from the input, so the gate can check the answer is for the request it sent. */
  paramsTag?: string;
  resolvedAt: string;
};

/* Durable tier-2 approval: waits without using compute until a reviewer answers through
   POST /api/approvals/resolve (which needs the reviewer token), or rejects after 4 hours. */
export async function tier2ApprovalWorkflow(input: Tier2ApprovalInput): Promise<Tier2ApprovalOutcome> {
  "use workflow";

  using hook = createHook<Tier2ResumePayload>({ token: approvalHookToken(input.approvalId) });

  const winner = await Promise.race([
    hook.then((payload) => ({ kind: "resumed" as const, payload })),
    sleep("4h").then(() => ({ kind: "timeout" as const })),
  ]);

  if (winner.kind === "timeout") {
    return {
      outcome: "reject",
      rawOutcome: "timeout",
      downgraded: false,
      ...(input.paramsTag ? { paramsTag: input.paramsTag } : {}),
      resolvedAt: new Date().toISOString(),
    };
  }

  const normalized = resolveTier2Policy(winner.payload.outcome);
  return {
    outcome: normalized.outcome,
    rawOutcome: winner.payload.outcome,
    downgraded: normalized.downgraded,
    responder: winner.payload.responder,
    ...(winner.payload.reviewer ? { reviewer: winner.payload.reviewer } : {}),
    ...(input.paramsTag ? { paramsTag: input.paramsTag } : {}),
    resolvedAt: new Date().toISOString(),
  };
}
