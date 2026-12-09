import { none } from "eve/channels/auth";
import { mcpChannel } from "eve/channels/mcp";

/* Public, anonymous, tools-only MCP server.
   agent: false -> no agent_start/get/update/cancel, so no model turns, no workflow runs, no AI Gateway spend.
   tools: true  -> publishes score_action and explain_tiers (deterministic, read-only) for direct calls. */
export default mcpChannel({
  auth: none(),
  route: "/mcp",
  agent: false,
  tools: true,
  skills: false,
  plainHttp: "forwarded-https",
});
