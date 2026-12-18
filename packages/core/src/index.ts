/* @johndfowler/burgee/core: the one shared module for scoring, mapping, budget, and policy.
   No dependencies, no I/O. Used by the burgee proxy and by the MCP server at mcp.johndfowler.com. */
export * from "./scorer.js";
export * from "./mapping.js";
export * from "./budget.js";
export * from "./policy.js";
export * from "./plan.js";
export * from "./popular-packages.js";
import { score, type Answers } from "./scorer.js";
import { mapToolCall, type ToolCallFacts, type MapOptions, type Mapped } from "./mapping.js";

/* Map a tool call and score it locally. */
export function scoreToolCall(facts: ToolCallFacts, opts: MapOptions = {}): Mapped & { tier: 1 | 2 | 3 } {
  const mapped = mapToolCall(facts, opts);
  return { ...mapped, tier: score(mapped.answers).tier };
}
export type { Answers };
export * from "./session.js";
export * from "./exposure.js";
export * from "./outcome.js";
export * from "./mcp-pin.js";
export { parse as parseShell, tokenize, expandVars, decodeAnsiC, decodeBase64, type Segment, type Parsed, type Redirect } from "./shell.js";
export { mappingTable, tierOf } from "./table.js";
export * from "./decision-class.js";
export * from "./attack.js";
export * from "./attack-enterprise.js";
export * from "./drill.js";
export * from "./framework.js";
export { PENNANT_FORMAT, isPennantId, comparePennantIds, type PennantPack, type PennantChange, type PennantCase, type PennantCredit } from "./pennant.js";
