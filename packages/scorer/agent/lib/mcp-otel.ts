import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { SERVER_VERSION } from "./card.js";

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

/* The span name and the attribute names below are the ones the burgee gate's decision span uses
   (packages/proxy/src/telemetry.ts), so one query reads both. */
export const SCORE_SPAN_NAME = "burgee score";
export const TRACER_NAME = "burgee-scorer";

/* One child span around the deterministic scoring call. It records the result only: the tier (1-3)
   and the highest factor score after the rules (0-3). Never the answers that were sent, the reasons
   text, a client name, a user agent, or an address. The span's own duration is the scoring latency.
   With no OpenTelemetry SDK registered (tests, local runs without eve), the API hands back a no-op span. */
export function traceScore<T extends { tier: number; scores: ReadonlyArray<{ score: number }> }>(run: () => T): T {
  const tracer = trace.getTracer(TRACER_NAME, SERVER_VERSION);
  return tracer.startActiveSpan(SCORE_SPAN_NAME, { kind: SpanKind.INTERNAL }, (span) => {
    try {
      const out = run();
      span.setAttribute("gen_ai.tool.name", "score_action");
      span.setAttribute("burgee.tier", out.tier);
      span.setAttribute("burgee.score", Math.max(...out.scores.map((s) => s.score)));
      return out;
    } catch (err) {
      /* The error's class name only; a message could echo what was sent. */
      span.setAttribute("error.type", err instanceof Error ? err.name : "unknown");
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw err;
    } finally {
      span.end();
    }
  });
}
