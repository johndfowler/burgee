import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { SERVER_VERSION } from "./card.js";

/* Why a child span and not attributes on eve's own `execute_tool score_action` span: inside a tool's
   execute, eve (through @vercel/agent-runs) makes its tool span the active one only as a span context
   (trace.wrapSpanContext), so trace.getActiveSpan() returns a non-recording span and setAttribute on it
   is dropped. eve's ToolContext exposes no span or attribute hook. A span started from the active
   context is a real child of eve's tool span, exported by the same pipeline. */
export const SCORE_SPAN_NAME = "burgee score";
export const TRACER_NAME = "burgee-scorer";

/* One child span around the deterministic scoring call. Attribute names match the burgee gate's
   decision span (packages/proxy/src/telemetry.ts), so one query reads both. Recorded: the MCP method
   and tool name, the tier (1-3), and the highest factor score after the rules (0-3). Never the answers
   that were sent, the reasons text, a client name, a user agent, or an address. The span's duration is
   the scoring time. With no OpenTelemetry SDK registered (tests, local runs), the API hands back a
   no-op span and the tool answers the same. */
export function traceScore<T extends { tier: number; scores: ReadonlyArray<{ score: number }> }>(run: () => T): T {
  const tracer = trace.getTracer(TRACER_NAME, SERVER_VERSION);
  return tracer.startActiveSpan(SCORE_SPAN_NAME, { kind: SpanKind.INTERNAL }, (span) => {
    try {
      const out = run();
      span.setAttribute("mcp.method.name", "tools/call");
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
