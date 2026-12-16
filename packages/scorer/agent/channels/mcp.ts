import { none } from "eve/channels/auth";
import { mcpChannel } from "eve/channels/mcp";
import { SERVER_INFO_NAME, SERVER_VERSION } from "../lib/card.js";
import { withSecurityHeaders } from "../lib/http.js";
import { addToolAnnotations, guardRoute, type Handler } from "../lib/guard.js";

/* Public, anonymous, tools-only MCP server.
   agent: false -> no agent_start/get/update/cancel, so no model turns, no workflow runs, no AI Gateway spend.
   tools: true  -> publishes score_action and explain_tiers (deterministic, read-only) for direct calls. */
const channel = mcpChannel({
  auth: none(),
  route: "/mcp",
  agent: false,
  tools: true,
  skills: false,
  plainHttp: "forwarded-https",
});

/* eve fills serverInfo with its own package version and this package's npm name. Rewrite them to
   SERVER_VERSION (the version the server card and the MCP Registry entry state) and SERVER_INFO_NAME.
   Matches initialize's "serverInfo" and server/discover's "_meta"."io.modelcontextprotocol/serverInfo".
   Only finite JSON / SSE replies are touched (stateless, tools-only, no long streams). */
const SERVER_INFO_VERSION = /("(?:io\.modelcontextprotocol\/)?serverInfo"\s*:\s*\{[^{}]*?"version"\s*:\s*")[^"]*(")/g;
const SERVER_INFO_NAMED = /("(?:io\.modelcontextprotocol\/)?serverInfo"\s*:\s*\{[^{}]*?"name"\s*:\s*")[^"]*(")/g;
/* The same pass adds the MCP tool annotations to tools/list results (lib/guard.ts). */
async function withServerVersion(res: Response): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  if (res.body === null || !(type.includes("application/json") || type.includes("text/event-stream"))) return res;
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  const versioned = text.replace(SERVER_INFO_VERSION, `$1${SERVER_VERSION}$2`).replace(SERVER_INFO_NAMED, `$1${SERVER_INFO_NAME}$2`);
  return new Response(addToolAnnotations(versioned, type), {
    headers,
    status: res.status,
    statusText: res.statusText,
  });
}

/* Each route also passes through guardRoute (lib/guard.ts): the per-instance rate limit with its RateLimit
   headers and one structured log line per request. Same method and path (eve channels: "Wrap an existing
   channel's routes"), plus the server version, tool annotations, and the security headers every other
   route on this server sends. */
export default {
  ...channel,
  routes: channel.routes.map((route) =>
    route.transport === "websocket"
      ? route
      : {
          ...route,
          handler: guardRoute(route.handler as Handler, withServerVersion, withSecurityHeaders) as typeof route.handler,
        },
  ),
} as typeof channel;
