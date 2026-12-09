import {
  decide,
  DEFAULT_BUDGET,
  scoreToolCall,
  type Decision,
  type Mapped,
  type Reason,
  type ToolCallFacts,
} from "@johndfowler/burgee-core";

export type SvelteKitScoreResponse = Mapped & {
  example: true;
  tier: 1 | 2 | 3;
  decision: Decision;
  reason: Reason;
  cost: number;
};

export function evaluateSvelteKitAction(body: unknown, cwd = "/work/demo"): SvelteKitScoreResponse {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("Request body must be a JSON object.");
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
    throw new Error("Provide kind, command, rawInput, or title.");
  }

  const scored = scoreToolCall(req, { cwd });
  const gate = decide(
    scored.tier,
    { spent: 0, actions: 0 },
    { budget: DEFAULT_BUDGET, whenNoPerson: "forward" },
    true,
    scored.signals,
  );
  return {
    ...scored,
    example: true,
    decision: gate.decision,
    reason: gate.reason,
    cost: gate.cost,
  };
}
