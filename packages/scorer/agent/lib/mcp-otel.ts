import { trace } from "@opentelemetry/api";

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
