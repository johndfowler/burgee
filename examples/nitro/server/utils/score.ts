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

export type NitroScoreResponse = Mapped & {
  example: true;
  tier: 1 | 2 | 3;
  decision: Decision;
  reason: Reason;
  cost: number;
  spent: number;
  cap: number;
};

/* Fixed public text for caller mistakes. Only these strings are ever returned in a 400. */
export const ACTION_INPUT_ERRORS = {
  not_object: "Request body must be a JSON object.",
  missing_fields: "Provide at least kind, command, rawInput, or title.",
} as const;

export type ActionInputErrorCode = keyof typeof ACTION_INPUT_ERRORS;

/* Thrown only for caller mistakes. Anything else is an unexpected failure and returns a generic 500. */
export class ActionInputError extends Error {
  constructor(readonly code: ActionInputErrorCode) {
    super(ACTION_INPUT_ERRORS[code]);
    this.name = "ActionInputError";
  }
}

export function evaluateNitroAction(
  body: unknown,
  cwd = "/work/demo",
  budget: BudgetConfig = DEFAULT_BUDGET,
  spentSoFar = 0,
): NitroScoreResponse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ActionInputError("not_object");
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
    throw new ActionInputError("missing_fields");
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
