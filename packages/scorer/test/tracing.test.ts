import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { SpanKind, SpanStatusCode, context, trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { score } from "../agent/lib/scorer.js";
import { scoreInput } from "../agent/lib/schemas.js";
import { SCORE_SPAN_NAME, TRACER_NAME, traceScore } from "../agent/lib/mcp-otel.js";
import scoreActionTool from "../agent/tools/score_action.js";

const exporter = new InMemorySpanExporter();
const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
trace.setGlobalTracerProvider(provider);

/* The only attributes the scoring span may carry. Anything else (an answer, a reason, a client name,
   a user agent) fails this test. */
const ALLOWED = new Set(["mcp.method.name", "gen_ai.tool.name", "burgee.tier", "burgee.score"]);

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
    expect(out.tier).toBe(2);
    expect(span.attributes).toEqual({ "mcp.method.name": "tools/call", "gen_ai.tool.name": "score_action", "burgee.tier": 2, "burgee.score": 2 });
    expect(span.status.code).toBe(SpanStatusCode.UNSET);
  });

  it("records the score the rules produced, never the answers that were sent", async () => {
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
  });

  it("answers the same as the scorer", async () => {
    const input = scoreInput.parse({ reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0 });
    expect(await (scoreActionTool as any).execute(input, {})).toEqual(score(input));
  });

  /* eve registers the global tracer provider and context manager through its own compiled
     @opentelemetry/api module. Before eve 1.11.0 that module was a vendored 1.9.1 copy, and the API ignores a
     global registered by an older minor version, so this package had to pin 1.9.1 or every span it started
     was a no-op on Vercel. Since eve 1.11.0 (vercel/eve#7175) the module hands out the app's installed copy
     (1.3 to 1.x) and keeps the vendored one only as a fallback. This checks that eve really uses ours: if
     it fell back, the burgee score span would silently stop recording. */
  it("shares this package's @opentelemetry/api with eve", async () => {
    const require = createRequire(import.meta.url);
    const apiIndex = join(dirname(require.resolve("eve/package.json")), "dist/src/compiled/@opentelemetry/api/index.js");
    expect(existsSync(apiIndex), "eve's compiled @opentelemetry/api entry moved; re-check by hand").toBe(true);
    const eveApi = await import(pathToFileURL(apiIndex).href);
    expect(eveApi.trace).toBe(trace);
    expect(eveApi.context).toBe(context);
  });
});
