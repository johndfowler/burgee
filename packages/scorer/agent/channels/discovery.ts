import { createHash } from "node:crypto";
import { defineChannel, GET, HEAD, OPTIONS } from "eve/channels";
import { AI_CATALOG, SERVER_CARD } from "../lib/card.js";
import { withSecurityHeaders } from "../lib/http.js";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "Content-Type, If-None-Match",
  "access-control-expose-headers": "ETag",
};

function doc(body: unknown, type: string) {
  const text = JSON.stringify(body, null, 2) + "\n";
  const etag = `"${createHash("sha256").update(text).digest("base64url").slice(0, 27)}"`;
  const respond = (request: Request, head: boolean) => {
    const headers = { ...CORS, "content-type": `${type}; charset=utf-8`, "cache-control": "public, max-age=3600", etag };
    if (request.headers.get("if-none-match") === etag) {
      return withSecurityHeaders(new Response(null, { status: 304, headers }));
    }
    return withSecurityHeaders(new Response(head ? null : text, { status: 200, headers }));
  };
  return {
    get: async (r: Request) => respond(r, false),
    head: async (r: Request) => respond(r, true),
  };
}

const card = doc(SERVER_CARD, "application/mcp-server-card+json");
const catalog = doc(AI_CATALOG, "application/ai-catalog+json");
const preflight = async () => withSecurityHeaders(new Response(null, { status: 204, headers: { ...CORS, "access-control-max-age": "86400" } }));

export default defineChannel({
  routes: [
    GET("/mcp/server-card", card.get),
    HEAD("/mcp/server-card", card.head),
    OPTIONS("/mcp/server-card", preflight),
    GET("/.well-known/ai-catalog.json", catalog.get),
    HEAD("/.well-known/ai-catalog.json", catalog.head),
    OPTIONS("/.well-known/ai-catalog.json", preflight),
  ],
});
