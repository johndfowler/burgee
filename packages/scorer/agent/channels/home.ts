import { defineChannel, GET, HEAD } from "eve/channels";
import { CARD_URL, MCP_URL } from "../lib/card.js";
import { withSecurityHeaders } from "../lib/http.js";

const index = `Blast-radius scorer: a public Model Context Protocol (MCP) server by John D. Fowler.

MCP endpoint (Streamable HTTP, no sign-in): ${MCP_URL}
Server card: ${CARD_URL}
Tools: score_action, explain_tiers (read-only, deterministic; nothing stored)
No authentication: anyone can call it, and it acts for no one. It reads no data, reaches no other system, and runs no model.
Rate limit: 60 requests per 60 seconds per IP address (HTTP 429 with Retry-After past that).
Logging: one log line per request with the method, tool name, status, and duration; never the arguments, results, or your IP address. Kept 1 day.
Security and threat model: https://github.com/johndfowler/burgee/blob/main/SECURITY.md#the-public-scorer-server-mcpjohndfowlercom
Human version: https://johndfowler.com/scorer/
Glama listing: https://glama.ai/mcp/connectors/io.github.johndfowler/blast-radius-scorer
`;
const headers = { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" };

export default defineChannel({
  routes: [
    GET("/", async () => withSecurityHeaders(new Response(index, { headers }))),
    HEAD("/", async () => withSecurityHeaders(new Response(null, { headers }))),
  ],
});
