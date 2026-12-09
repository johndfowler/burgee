import { defineChannel, GET, HEAD } from "eve/channels";
import { CARD_URL, MCP_URL } from "../lib/card.js";
import { withSecurityHeaders } from "../lib/http.js";

const index = `Blast-radius scorer: a public Model Context Protocol (MCP) server by John D. Fowler.

MCP endpoint (Streamable HTTP, no sign-in): ${MCP_URL}
Server card: ${CARD_URL}
Tools: score_action, explain_tiers (read-only, deterministic; nothing stored)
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
