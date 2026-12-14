import { describe, expect, it } from "vitest";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { scoreInput } from "../agent/lib/schemas.js";
import { SCORE_SPAN_NAME, TRACER_NAME, traceScore } from "../agent/lib/mcp-otel.js";
import scoreActionTool from "../agent/tools/score_action.js";

const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));

/* The only attributes the scoring span may carry. Anything else (an answer, a reason, a client name,
   a user agent) fails this test. */
const ALLOWED = new Set(["gen_ai.tool.name", "burgee.tier", "burgee.score"]);

async function scored(answers: Record<string, unknown>) {
  exporter.reset();
  const out = await (scoreActionTool as any).execute(scoreInput.parse(answers), {});
  const spans = exporter.getFinishedSpans().filter((s) => s.name === SCORE_SPAN_NAME);
  expect(spans).toHaveLength(1);
  return { out, span: spans[0]! };
}

describe("score_action tracing", () => {
  it("records one internal span per score with the tier and top score only", async () => {
    const { out, span } = await scored({ reversibility: 2, reach: 1, sensitivity: 0, who_else_cares: 0 });
    expect(span.kind).toBe(SpanKind.INTERNAL);
    expect(span.instrumentationScope.name).toBe(TRACER_NAME);
    expect(span.attributes).toEqual({ "gen_ai.tool.name": "score_action", "burgee.tier": out.tier, "burgee.score": 2 });
    expect(out.tier).toBe(2);
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("records the score after the rules, not the answers that were sent", async () => {
    const { out, span } = await scored({ reversibility: 1, reach: 0, sensitivity: 0, who_else_cares: 0, undo_within_reach: true, agent_unsure: true });
    expect(out.tier).toBe(3);
    expect(span.attributes["burgee.tier"]).toBe(3);
    expect(span.attributes["burgee.score"]).toBe(3);
    for (const key of Object.keys(span.attributes)) expect(ALLOWED.has(key)).toBe(true);
    const text = JSON.stringify(span.attributes);
    for (const leaked of ["reversibility", "undo_within_reach", "agent_unsure", "Reversibility raised", out.next_step]) expect(text).not.toContain(leaked);
  });

  it("marks a failed score with the error class name only and rethrows", () => {
    exporter.reset();
    expect(() =>
      traceScore(() => {
        throw new RangeError("rm -rf / was in here");
      }),
    ).toThrow(RangeError);
    const [span] = exporter.getFinishedSpans();
    expect(span!.status.code).toBe(SpanStatusCode.ERROR);
    expect(span!.attributes).toEqual({ "error.type": "RangeError" });
    expect(span!.events).toHaveLength(0);
    expect(JSON.stringify({ a: span!.attributes, s: span!.status, e: span!.events, n: span!.name })).not.toContain("rm -rf");
  });
});
