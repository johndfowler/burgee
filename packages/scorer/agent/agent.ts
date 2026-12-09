import { defineAgent } from "eve";

/* No model turns are reachable: the only channel is the MCP channel with agent: false,
   and the default eve HTTP session channel is disabled in agent/channels/eve.ts.
   The model below is a scaffold requirement and is never called. */
export default defineAgent({
  model: "zai/glm-5.3-flash",
  reasoning: "high",
});
