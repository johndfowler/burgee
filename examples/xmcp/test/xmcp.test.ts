import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fingerprintTools, jsonSchema, tool } from "ai";
import { PINNED_SCORE_ACTION } from "@johndfowler/burgee";
import { score, SOURCE_URL } from "@johndfowler/burgee-core";
import { explainInput, scoreInput } from "../src/lib/schemas.js";
import scoreAction, { metadata as scoreMetadata } from "../src/tools/score_action.js";
import explainTiers, { metadata as explainMetadata } from "../src/tools/explain_tiers.js";

const PINNED_EXPLAIN_TIERS = "BFaAsyrNr35uOprka5_QHa7lGngdfdbVDT9B6tC8sSo";

function stripSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...schema };
  delete copy.$schema;
  return copy;
}

describe("@johndfowler/burgee-example-xmcp", () => {
  it("matches @johndfowler/burgee-core tiers deterministically across tiers 1, 2, and 3", () => {
    const t1 = scoreInput.parse({ reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0 });
    expect(scoreAction(t1).structuredContent.tier).toBe(1);
    expect(scoreAction(t1).structuredContent.tier).toBe(score(t1).tier);

    const t2 = scoreInput.parse({ reversibility: 1, reach: 1, sensitivity: 0, who_else_cares: 0, agent_unsure: true });
    expect(scoreAction(t2).structuredContent.tier).toBe(2);

    const t3 = scoreInput.parse({ reversibility: 1, reach: 0, sensitivity: 0, who_else_cares: 0, undo_within_reach: true });
    expect(scoreAction(t3).structuredContent.tier).toBe(3);
  });

  it("rejects raw command, path, and title fields strictly", () => {
    for (const extra of [{ command: "cat .env" }, { path: ".env" }, { title: "Read file" }]) {
      expect(() =>
        scoreAction({
          reversibility: 0,
          reach: 0,
          sensitivity: 0,
          who_else_cares: 0,
          ...extra,
        } as any),
      ).toThrow();
    }
  });

  it("preserves exact AI SDK MCP tool fingerprint parity with PINNED_SCORE_ACTION and PINNED_EXPLAIN_TIERS", async () => {
    const exp = explainTiers();
    expect(exp.model.source).toBe(SOURCE_URL);
    expect(exp.tiers.map((t) => t.tier)).toEqual([1, 2, 3]);

    const fingerprints = await fingerprintTools({
      score_action: tool({
        description: scoreMetadata.description,
        inputSchema: jsonSchema(stripSchemaMeta(z.toJSONSchema(scoreInput, { io: "input" }) as Record<string, unknown>)),
      }),
      explain_tiers: tool({
        description: explainMetadata.description,
        inputSchema: jsonSchema(stripSchemaMeta(z.toJSONSchema(explainInput, { io: "input" }) as Record<string, unknown>)),
      }),
    });

    expect(fingerprints.score_action).toBe(PINNED_SCORE_ACTION);
    expect(fingerprints.explain_tiers).toBe(PINNED_EXPLAIN_TIERS);
  });
});
