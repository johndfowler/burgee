import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";

/* This server runs no model. eve requires agent.ts to name a model, so the model is chosen by a function
   that refuses: if a model turn were ever started, eve would call it before the first model call and the
   turn would fail with this error, with no request sent to any model provider.
   No route can start a turn anyway: the only channel is the MCP channel with agent: false (no
   agent_start), and the default eve HTTP session channel is disabled in agent/channels/eve.ts.
   test/scorer.test.ts checks both. */
export default defineAgent({
  model: defineDynamic(() => {
    throw new Error("burgee-scorer runs no model: it serves only the deterministic score_action and explain_tiers tools.");
  }),
  defaultTools: false,
});
