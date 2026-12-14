import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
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

  /* eve registers the global tracer provider and context manager with its own bundled copy of
     @opentelemetry/api. The API refuses a global registered by an older minor version, so a newer copy
     here gets no-op tracing on Vercel and records nothing, silently. */
  it("uses an @opentelemetry/api no newer than the copy eve registers", () => {
    const require = createRequire(import.meta.url);
    const evePkg = require.resolve("eve/package.json");
    const apiIndex = join(dirname(evePkg), "dist/src/compiled/@opentelemetry/api/index.js");
    const chunk = /from\s*"([^"]+)"/.exec(readFileSync(apiIndex, "utf8"))?.[1];
    expect(chunk, "eve's bundled @opentelemetry/api entry moved; re-check this pin by hand").toBeTruthy();
    const eveApi = /`(1\.\d+\.\d+)`/.exec(readFileSync(resolve(dirname(apiIndex), chunk!), "utf8"))?.[1];
    expect(eveApi, "could not read eve's bundled @opentelemetry/api version").toBeTruthy();
    const entry = require.resolve("@opentelemetry/api");
    const root = entry.slice(0, entry.lastIndexOf("/@opentelemetry/api/") + "/@opentelemetry/api/".length);
    const ours = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version as string;
    const minor = (v: string) => Number(v.split(".")[1]);
    expect(minor(ours), `@opentelemetry/api ${ours} here, ${eveApi} in eve`).toBeLessThanOrEqual(minor(eveApi!));
  });
});
