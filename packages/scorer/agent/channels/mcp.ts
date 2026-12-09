import { none } from "eve/channels/auth";
import { mcpChannel } from "eve/channels/mcp";
import { SERVER_INFO_NAME, SERVER_VERSION } from "../lib/card.js";
import { withSecurityHeaders } from "../lib/http.js";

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
async function withServerVersion(res: Response): Promise<Response> {
  const type = res.headers.get("content-type") ?? "";
  if (res.body === null || !(type.includes("application/json") || type.includes("text/event-stream"))) return res;
  const text = await res.text();
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  return new Response(text.replace(SERVER_INFO_VERSION, `$1${SERVER_VERSION}$2`).replace(SERVER_INFO_NAMED, `$1${SERVER_INFO_NAME}$2`), {
    headers,
    status: res.status,
    statusText: res.statusText,
  });
}

/* Documented wrap pattern (eve channels: "Wrap an existing channel's routes"): same method and path,
   plus the server version and the security headers every other route on this server sends. */
export default {
  ...channel,
  routes: channel.routes.map((route) =>
    route.transport === "websocket"
      ? route
      : {
          ...route,
          handler: async (request: Request, args: Parameters<typeof route.handler>[1]) =>
            withSecurityHeaders(await withServerVersion(await route.handler(request, args))),
        },
  ),
} as typeof channel;
