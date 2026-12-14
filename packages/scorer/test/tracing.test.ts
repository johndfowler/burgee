import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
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

  /* eve registers the global tracer and context with its own bundled copy of @opentelemetry/api. The
     OpenTelemetry API refuses a global registered by an older minor version, so a newer copy here would
     make trace.getActiveSpan() return nothing on Vercel and record no attributes, silently. */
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
