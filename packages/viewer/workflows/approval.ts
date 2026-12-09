import { createHook, sleep } from "workflow";
import type { Signal } from "@johndfowler/burgee-core";
import { resolveTier2Policy, type Tier2OutcomeValue } from "@/lib/approval-policy";
import { readAllowAlwaysMode } from "./steps";

export type Tier2ApprovalInput = {
  hookToken: string;
  sessionId: string;
  tool: string;
  kind: string;
  tier: 2;
  signals: readonly Signal[];
  cost: number;
  spent: number;
  cap: number;
};

export type Tier2ResumePayload = {
  outcome: Tier2OutcomeValue;
  responder?: string;
};

export type Tier2ApprovalOutcome = {
  outcome: Tier2OutcomeValue;
  rawOutcome: Tier2OutcomeValue | "timeout";
  downgraded: boolean;
  responder?: string;
  resolvedAt: string;
};

/* Durable tier-2 approval workflow: pauses with zero compute on createHook until a person
   responds via Web Chat card, Slack button, or HTTP resolve, or fails closed after 4 hours. */
export async function tier2ApprovalWorkflow(input: Tier2ApprovalInput): Promise<Tier2ApprovalOutcome> {
  "use workflow";

  using hook = createHook<Tier2ResumePayload>({ token: input.hookToken });

  const winner = await Promise.race([
    hook.then((payload) => ({ kind: "resumed" as const, payload })),
    sleep("4h").then(() => ({ kind: "timeout" as const })),
  ]);

  if (winner.kind === "timeout") {
    return {
      outcome: "reject",
      rawOutcome: "timeout",
      downgraded: false,
      resolvedAt: new Date().toISOString(),
    };
  }

  const mode = await readAllowAlwaysMode();
  const normalized = resolveTier2Policy(winner.payload.outcome, mode);

  return {
    outcome: normalized.outcome,
    rawOutcome: winner.payload.outcome,
    downgraded: normalized.downgraded,
    responder: winner.payload.responder,
    resolvedAt: new Date().toISOString(),
  };
}
