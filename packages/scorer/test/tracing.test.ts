import { describe, expect, it } from "vitest";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { score } from "../agent/lib/scorer.js";
import { scoreInput } from "../agent/lib/schemas.js";
import { recordScore } from "../agent/lib/mcp-otel.js";
import scoreActionTool from "../agent/tools/score_action.js";

const exporter = new InMemorySpanExporter();
const tracer = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }).getTracer("test");

function recorded(answers: Record<string, unknown>) {
  exporter.reset();
  const out = score(scoreInput.parse(answers));
  const span = tracer.startSpan("execute_tool score_action");
  recordScore(span, out);
  span.end();
  return { out, attributes: exporter.getFinishedSpans()[0]!.attributes };
}

describe("score_action tracing", () => {
  it("records the tier and the top score after the rules, and nothing else", () => {
    const { out, attributes } = recorded({ reversibility: 2, reach: 1, sensitivity: 0, who_else_cares: 0 });
    expect(out.tier).toBe(2);
    expect(attributes).toEqual({ "burgee.tier": 2, "burgee.score": 2 });
  });

  it("records the score the rules produced, never the answers that were sent", () => {
    const { out, attributes } = recorded({ reversibility: 1, reach: 0, sensitivity: 0, who_else_cares: 0, undo_within_reach: true, agent_unsure: true });
    expect(out.tier).toBe(3);
    expect(attributes).toEqual({ "burgee.tier": 3, "burgee.score": 3 });
    const text = JSON.stringify(attributes);
    for (const leaked of ["reversibility", "undo_within_reach", "agent_unsure", "Reversibility raised", out.next_step]) expect(text).not.toContain(leaked);
  });

  it("scores the same with no active span (no OpenTelemetry SDK registered)", async () => {
    expect(() => recordScore(undefined, { tier: 1, scores: [{ score: 0 }] })).not.toThrow();
    const input = scoreInput.parse({ reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0 });
    expect(await (scoreActionTool as any).execute(input, {})).toEqual(score(input));
  });
});
