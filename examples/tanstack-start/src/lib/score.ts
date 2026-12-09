import {
  decide,
  DEFAULT_BUDGET,
  scoreToolCall,
  spend,
  type BudgetConfig,
  type Decision,
  type Mapped,
  type Reason,
  type ToolCallFacts,
} from "@johndfowler/burgee-core";

export type TanStackScoreResponse = Mapped & {
  example: true;
  tier: 1 | 2 | 3;
  decision: Decision;
  reason: Reason;
  cost: number;
  spent: number;
  cap: number;
};

export function evaluateTanStackAction(
  body: unknown,
  cwd = "/work/demo",
  budget: BudgetConfig = DEFAULT_BUDGET,
  spentSoFar = 0,
): TanStackScoreResponse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Action payload must be an object.");
  }
  const obj = body as Record<string, unknown>;
  const req: ToolCallFacts = {
    kind: typeof obj.kind === "string" ? obj.kind : undefined,
    title: typeof obj.title === "string" ? obj.title : undefined,
    rawInput:
      obj.rawInput && typeof obj.rawInput === "object" && !Array.isArray(obj.rawInput)
        ? (obj.rawInput as Record<string, unknown>)
        : typeof obj.command === "string"
          ? { command: obj.command }
          : undefined,
  };
  if (!req.kind && !req.rawInput && !req.title) {
    throw new Error("Provide at least kind, command, rawInput, or title.");
  }

  const scored = scoreToolCall(req, { cwd });
  const gate = decide(
    scored.tier,
    { spent: spentSoFar, actions: 0 },
    { budget, whenNoPerson: "forward" },
    true,
    scored.signals,
  );
  const next =
    gate.decision === "deny"
      ? { spent: spentSoFar }
      : spend({ spent: spentSoFar, actions: 0 }, scored.tier, budget);

  return {
    ...scored,
    example: true,
    decision: gate.decision,
    reason: gate.reason,
    cost: gate.cost,
    spent: next.spent,
    cap: budget.cap,
  };
}
