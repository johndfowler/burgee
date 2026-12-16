import { createHash } from "node:crypto";

/* Request guards for the public, anonymous MCP endpoint: tool annotations, a per-instance rate limit,
   and one structured log line per request. None of them reads, keeps, or logs what a caller sends. */

/* MCP tool annotations (spec: ToolAnnotations). eve publishes authored tools without annotations, so the
   MCP channel wrapper adds them to tools/list replies. Both tools compute a fixed answer from their input
   and touch nothing else: read-only, never destructive, same input gives the same output, and no
   outside world is reached.
   No "title" on purpose: the AI SDK MCP client copies annotations.title into the tool's title, and
   fingerprintTools hashes the title, so a title would change the score_action fingerprint that released
   burgee versions pin (ADR 0005). The four hints are not part of the fingerprint. */
export const READ_ONLY_TOOL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

export const TOOL_ANNOTATIONS: Readonly<Record<string, typeof READ_ONLY_TOOL>> = {
  score_action: READ_ONLY_TOOL,
  explain_tiers: READ_ONLY_TOOL,
};

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

function annotateMessage(msg: Json): boolean {
  if (msg === null || typeof msg !== "object" || Array.isArray(msg)) return false;
  const result = msg.result;
  if (result === null || typeof result !== "object" || Array.isArray(result)) return false;
  const tools = result.tools;
  if (!Array.isArray(tools)) return false;
  let changed = false;
  for (const t of tools) {
    if (t === null || typeof t !== "object" || Array.isArray(t) || typeof t.name !== "string") continue;
    const hints = TOOL_ANNOTATIONS[t.name];
    if (!hints) continue;
    const prior = t.annotations !== null && typeof t.annotations === "object" && !Array.isArray(t.annotations) ? t.annotations : {};
    t.annotations = { ...prior, ...hints };
    changed = true;
  }
  return changed;
}

/* Adds the annotations to a tools/list result in a JSON body or in the data lines of a finite SSE body.
   Every other message passes through byte for byte. */
export function addToolAnnotations(body: string, contentType: string): string {
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(body) as Json;
      const msgs = Array.isArray(parsed) ? parsed : [parsed];
      let changed = false;
      for (const m of msgs) changed = annotateMessage(m) || changed;
      return changed ? JSON.stringify(parsed) : body;
    } catch {
      return body;
    }
  }
  if (contentType.includes("text/event-stream")) {
    return body
      .split("\n")
      .map((line) => {
        if (!line.startsWith("data:") || !line.includes('"tools"')) return line;
        try {
          const parsed = JSON.parse(line.slice(5)) as Json;
          return annotateMessage(parsed) ? `data: ${JSON.stringify(parsed)}` : line;
        } catch {
          return line;
        }
      })
      .join("\n");
  }
  return body;
}

/* Rate limit. The edge limit is a Vercel Firewall rule on the project: 60 requests per 60 seconds per IP
   address on /mcp, fixed window. This in-process limit is a second line with the same numbers, for when
   the edge rule is off or a request reaches the function another way. It is per instance (an instance
   keeps no shared state), so it is a backstop, not an exact global count.
   The caller's IP address is never stored or logged: only a salted SHA-256 prefix is kept, in memory,
   for the current window, and the salt is random per instance. */
export const RATE_LIMIT = { limit: 60, windowSeconds: 60 } as const;
export const RATE_LIMIT_POLICY = `"ip";q=${RATE_LIMIT.limit};w=${RATE_LIMIT.windowSeconds}`;
const MAX_KEYS = 50_000;

export class FixedWindowLimiter {
  #counts = new Map<string, number>();
  #windowStart: number;
  readonly #salt = createHash("sha256").update(`${Math.random()}${Date.now()}${process.pid}`).digest("hex");

  constructor(
    readonly limit: number = RATE_LIMIT.limit,
    readonly windowMs: number = RATE_LIMIT.windowSeconds * 1000,
    private readonly now: () => number = Date.now,
  ) {
    this.#windowStart = now();
  }

  /* Counts one request for this caller. Returns whether it is allowed, how many are left in this window,
     and the seconds until the window resets. */
  take(callerKey: string): { allowed: boolean; remaining: number; resetSeconds: number } {
    const t = this.now();
    if (t - this.#windowStart >= this.windowMs || this.#counts.size >= MAX_KEYS) {
      this.#counts.clear();
      this.#windowStart = t;
    }
    const key = createHash("sha256").update(this.#salt).update(callerKey).digest("base64url").slice(0, 16);
    const n = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, n);
    const resetSeconds = Math.max(1, Math.ceil((this.#windowStart + this.windowMs - t) / 1000));
    return { allowed: n <= this.limit, remaining: Math.max(0, this.limit - n), resetSeconds };
  }
}

/* The caller key for the limit: the client address Vercel sets (x-real-ip), else the first
   x-forwarded-for entry, else one shared bucket. Used only as limiter input, never logged. */
export function callerKey(request: Request): string {
  const real = request.headers.get("x-real-ip");
  if (real) return real.trim();
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return "unknown";
}

export function rateLimitHeaders(r: { remaining: number; resetSeconds: number }): Record<string, string> {
  return { "ratelimit-policy": RATE_LIMIT_POLICY, ratelimit: `"ip";r=${r.remaining};t=${r.resetSeconds}` };
}

export function rateLimitedResponse(r: { remaining: number; resetSeconds: number }): Response {
  return Response.json(
    { jsonrpc: "2.0", id: null, error: { code: -32029, message: `Rate limit: ${RATE_LIMIT.limit} requests per ${RATE_LIMIT.windowSeconds} seconds per IP address. Retry after ${r.resetSeconds} seconds.` } },
    { status: 429, headers: { ...rateLimitHeaders(r), "retry-after": String(r.resetSeconds), "cache-control": "no-store" } },
  );
}

/* Structured request log: one JSON line per /mcp request on stdout, which Vercel keeps as runtime logs
   (1 day on the Pro plan). Only fixed labels: the JSON-RPC method (from a closed list), the tool name
   (only if it is one of this server's tools), the protocol version (only if date-shaped), the HTTP
   status, whether the rate limit answered, and the duration. Never the tool arguments, the result, an IP
   address, a user agent, a session ID, or any free text from the request. */
const METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "notifications/cancelled",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "resources/templates/list",
  "resources/read",
  "prompts/list",
  "prompts/get",
  "server/discover",
  "logging/setLevel",
  "completion/complete",
]);
const VERSION_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

export type RequestLabels = { method: string; tool?: string; protocol?: string };

export function requestLabels(request: Request, body: unknown): RequestLabels {
  const header = request.headers.get("mcp-protocol-version") ?? "";
  const labels: RequestLabels = { method: request.method === "POST" ? "other" : request.method.toLowerCase() };
  if (VERSION_SHAPE.test(header)) labels.protocol = header;
  if (request.method !== "POST") return labels;
  if (Array.isArray(body)) return { ...labels, method: "batch" };
  if (body === null || typeof body !== "object") return labels;
  const m = (body as { method?: unknown }).method;
  if (typeof m === "string" && METHODS.has(m)) labels.method = m;
  const params = (body as { params?: unknown }).params;
  if (params !== null && typeof params === "object") {
    const name = (params as { name?: unknown }).name;
    if (labels.method === "tools/call" && typeof name === "string") labels.tool = name in TOOL_ANNOTATIONS ? name : "unknown";
    const pv = (params as { protocolVersion?: unknown }).protocolVersion;
    if (labels.method === "initialize" && typeof pv === "string" && VERSION_SHAPE.test(pv)) labels.protocol = pv;
  }
  return labels;
}

export function logLine(labels: RequestLabels, status: number, rateLimited: boolean, durationMs: number): string {
  return JSON.stringify({
    event: "mcp.request",
    method: labels.method,
    ...(labels.tool ? { tool: labels.tool } : {}),
    ...(labels.protocol ? { protocol: labels.protocol } : {}),
    status,
    rate_limited: rateLimited,
    duration_ms: Math.round(durationMs),
  });
}

/* Reads the JSON-RPC body only to pick the fixed log labels (requestLabels); nothing from it is kept.
   Bodies over eve's 1 MiB limit are not read here (eve answers 413). */
const MAX_LABEL_BODY = 1_048_576;
async function peekBody(request: Request): Promise<unknown> {
  if (request.method !== "POST") return undefined;
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > MAX_LABEL_BODY) return undefined;
  try {
    const text = await request.clone().text();
    return text.length > MAX_LABEL_BODY ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}

export type Handler = (request: Request, args: never) => Promise<Response>;
const sharedLimiter = new FixedWindowLimiter();

/* Wraps one MCP route: rate limit first (a limited request never reaches the tools), then the handler,
   then the reply transform, the RateLimit headers, the log line, and the final header pass. */
export function guardRoute(
  handler: Handler,
  transform: (res: Response) => Promise<Response>,
  finish: (res: Response) => Response,
  limiter: FixedWindowLimiter = sharedLimiter,
  log: (line: string) => void = console.log,
): Handler {
  return async (request, args) => {
    const started = performance.now();
    const labels = requestLabels(request, await peekBody(request));
    const rl = limiter.take(callerKey(request));
    let res: Response;
    if (!rl.allowed) {
      res = rateLimitedResponse(rl);
    } else {
      const out = await transform(await handler(request, args));
      const headers = new Headers(out.headers);
      for (const [k, v] of Object.entries(rateLimitHeaders(rl))) headers.set(k, v);
      res = new Response(out.body, { headers, status: out.status, statusText: out.statusText });
    }
    log(logLine(labels, res.status, !rl.allowed, performance.now() - started));
    return finish(res);
  };
}
