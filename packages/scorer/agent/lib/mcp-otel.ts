import { trace, type Span } from "@opentelemetry/api";

/* Standard OpenTelemetry MCP semantic-convention attributes (mcp.method.name, gen_ai.tool.name, error.type)
   plus bounded labels that Vercel MCP Observability reads. No arguments, results, user agents, or IPs. */
const TOOLS = new Set(["score_action", "explain_tiers"]);
const CLIENTS = ["claude", "cursor", "codex", "opencode", "ai-sdk", "node", "python", "go", "burgee"];

export function labelMcpSpan(method: string, toolName?: string, clientName?: string): void {
  const span = trace.getActiveSpan();
  if (!span) return;
  span.setAttribute("mcp.method.name", method);
  if (toolName && TOOLS.has(toolName)) {
    span.setAttribute("gen_ai.tool.name", toolName);
    span.setAttribute("gen_ai.operation.name", "execute_tool");
  }
  if (clientName) {
    const lower = clientName.toLowerCase();
    const matched = CLIENTS.find((c) => lower.includes(c)) ?? "other";
    span.setAttribute("mcp.client.name", matched);
  }
}

/* The result of one score, on the span eve already opens around the tool call
   (execute_tool score_action, whose duration is the scoring time). Attribute names match the burgee
   gate's decision span (packages/proxy/src/telemetry.ts), so one query reads both. Recorded: the tier
   (1-3) and the highest factor score after the rules (0-3). Never the answers that were sent, the
   reasons text, a client name, a user agent, or an address. */
export function recordScore(span: Span | undefined, out: { tier: number; scores: ReadonlyArray<{ score: number }> }): void {
  if (!span) return;
  span.setAttribute("burgee.tier", out.tier);
  span.setAttribute("burgee.score", Math.max(...out.scores.map((s) => s.score)));
}
