import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fingerprintTools, jsonSchema, tool } from "ai";
import { PINNED_SCORE_ACTION } from "@johndfowler/burgee";
import { score, SOURCE_URL } from "../agent/lib/scorer.js";
import { scoreInput, scoreOutput } from "../agent/lib/schemas.js";
import { SECURITY_HEADERS, withSecurityHeaders } from "../agent/lib/http.js";
import { AI_CATALOG, CARD_URL, MCP_URL, SERVER_CARD, SERVER_NAME, SUPPORTED_PROTOCOL_VERSIONS } from "../agent/lib/card.js";
import scoreActionTool from "../agent/tools/score_action.js";
import explainTiersTool from "../agent/tools/explain_tiers.js";
import agentConfig from "../agent/agent.js";
import mcpChannelConfig from "../agent/channels/mcp.js";
import eveChannelConfig from "../agent/channels/eve.js";
import homeChannel from "../agent/channels/home.js";
import discoveryChannel from "../agent/channels/discovery.js";

const PINNED_EXPLAIN_TIERS = "BFaAsyrNr35uOprka5_QHa7lGngdfdbVDT9B6tC8sSo";

function stripSchemaMeta(schema: Record<string, unknown>): Record<string, unknown> {
  const copy = { ...schema };
  delete copy.$schema;
  return copy;
}

describe("@johndfowler/burgee-scorer", () => {
  it("disables model session turns and eve default channel", () => {
    expect(agentConfig).toBeTruthy();
    expect(eveChannelConfig).toBeTruthy();
    expect(mcpChannelConfig).toBeTruthy();
    /* agent.ts names no model ID: its model is a function that refuses, so no model call can happen. */
    const agentSource = readFileSync(new URL("../agent/agent.ts", import.meta.url), "utf8");
    expect(agentSource).not.toMatch(/model:\s*["'`]/);
    expect(agentSource).toContain("throw new Error(");
    /* The MCP channel publishes tools only: no agent_start, so no route starts a model turn. */
    const mcpSource = readFileSync(new URL("../agent/channels/mcp.ts", import.meta.url), "utf8");
    expect(mcpSource).toMatch(/agent:\s*false/);
  });

  it("scores deterministic tier 1, tier 2, and tier 3 action inputs identically to @johndfowler/burgee/core", async () => {
    const t1 = scoreInput.parse({
      reversibility: 0,
      reach: 0,
      sensitivity: 0,
      who_else_cares: 0,
    });
    const out1 = await (scoreActionTool as any).execute(t1, {});
    expect(out1.tier).toBe(1);
    expect(scoreOutput.parse(out1).tier).toBe(score(t1).tier);

    const t2 = scoreInput.parse({
      reversibility: 1,
      reach: 1,
      sensitivity: 0,
      who_else_cares: 0,
      agent_unsure: true,
    });
    const out2 = await (scoreActionTool as any).execute(t2, {});
    expect(out2.tier).toBe(2);
    expect(out2.tier).toBe(score(t2).tier);

    const t3Safety = scoreInput.parse({
      reversibility: 0,
      reach: 0,
      sensitivity: 0,
      who_else_cares: 0,
      touches_safety_decision: true,
    });
    const out3 = await (scoreActionTool as any).execute(t3Safety, {});
    expect(out3.tier).toBe(3);

    const t3Identity = scoreInput.parse({
      reversibility: 0,
      reach: 0,
      sensitivity: 0,
      who_else_cares: 0,
      touches_identity_trust: true,
    });
    expect((await (scoreActionTool as any).execute(t3Identity, {})).tier).toBe(3);

    const t3UndoReach = scoreInput.parse({
      reversibility: 1,
      reach: 0,
      sensitivity: 0,
      who_else_cares: 0,
      undo_within_reach: true,
    });
    expect((await (scoreActionTool as any).execute(t3UndoReach, {})).tier).toBe(3);
  });

  it("rejects free-text extra keys on scoreInput so commands and paths never reach the scorer", () => {
    for (const extra of [{ command: "ls" }, { path: ".env" }, { title: "Read file" }]) {
      expect(() =>
        scoreInput.parse({
          reversibility: 0,
          reach: 0,
          sensitivity: 0,
          who_else_cares: 0,
          ...extra,
        }),
      ).toThrow();
    }
  });

  it("explains tiers and matches the pinned MCP tool fingerprints", async () => {
    const explanation = await (explainTiersTool as any).execute({}, {});
    expect(explanation.model.source).toBe(SOURCE_URL);
    expect(explanation.tiers.map((t: { tier: number }) => t.tier)).toEqual([1, 2, 3]);
    expect(explanation.questions).toHaveLength(4);
    expect(explanation.checks).toHaveLength(4);

    const fingerprints = await fingerprintTools({
      score_action: tool({
        description: (scoreActionTool as any).description,
        inputSchema: jsonSchema(stripSchemaMeta(z.toJSONSchema(scoreInput, { io: "input" }) as Record<string, unknown>)),
      }),
      explain_tiers: tool({
        description: (explainTiersTool as any).description,
        inputSchema: jsonSchema(stripSchemaMeta(z.toJSONSchema(z.strictObject({}), { io: "input" }) as Record<string, unknown>)),
      }),
    });
    expect(fingerprints.score_action).toBe(PINNED_SCORE_ACTION);
    expect(fingerprints.explain_tiers).toBe(PINNED_EXPLAIN_TIERS);
  });

  it("serves discovery metadata and security headers", async () => {
    expect(SERVER_CARD.name).toBe(SERVER_NAME);
    expect(SERVER_CARD.remotes[0].url).toBe(MCP_URL);
    /* The card lists every revision the server negotiates, including 2025-06-18 (it answered that before the card said so). */
    expect([...SERVER_CARD.remotes[0].supportedProtocolVersions]).toEqual(["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"]);
    expect(SERVER_CARD.remotes[0].supportedProtocolVersions).toBe(SUPPORTED_PROTOCOL_VERSIONS);
    expect(AI_CATALOG.entries[0].url).toBe(CARD_URL);

    const res = withSecurityHeaders(new Response("ok", { status: 200 }));
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      expect(res.headers.get(key)).toBe(value);
    }

    const routes = (discoveryChannel as any).routes ?? [];
    const getCard = routes.find((r: any) => r.method === "GET" && r.path === "/mcp/server-card");
    expect(getCard).toBeTruthy();
    const cardRes = await getCard.handler(new Request(CARD_URL));
    expect(cardRes.status).toBe(200);
    expect(await cardRes.json()).toEqual(SERVER_CARD);
    const etag = cardRes.headers.get("etag")!;
    const notModified = await getCard.handler(new Request(CARD_URL, { headers: { "if-none-match": etag } }));
    expect(notModified.status).toBe(304);

    const homeRoutes = (homeChannel as any).routes ?? [];
    const getHome = homeRoutes.find((r: any) => r.method === "GET" && r.path === "/");
    expect(getHome).toBeTruthy();
    const homeRes = await getHome.handler(new Request("https://mcp.johndfowler.com/"));
    expect(homeRes.status).toBe(200);
    const home = await homeRes.text();
    expect(home).toContain("score_action");
    expect(home).toContain("Rate limit: 60 requests per 60 seconds per IP address");
    expect(home).toContain("No authentication");
  });
});
