/* Optional non-blocking shipper for decision and notice telemetry off the hot path (for example into Vercel Queues).
   Strict zero-content guarantee: validates an explicit closed set of fields (fixed codes and numbers only)
   so commands, titles, file paths, and agent outputs can never leave the machine through the sink. */
import { z } from "zod";
import { CREDENTIAL_CLASSES, type CredentialClass, type Signal } from "./core/index.js";
import { toOcsf } from "./ocsf.js";
import { wireDisplay, type ApprovalDisplay } from "./approval-display.js";

const SafeLabel = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);
/* An MCP server or tool label (mcpLabel in the core): the same set as the ledger's, which also allows "@" and "/". */
const McpLabel = z.string().regex(/^[A-Za-z0-9_.:@/-]{1,64}$/);
const AgentHash = z.string().regex(/^[0-9a-f]{16}$/);

/* More than there are signals, so an event that trips many rules is never dropped for it. */
const MAX_SIGNALS = 64;
export const ExportedDecisionSchema = z.strictObject({
  type: z.literal("decision"),
  sessionId: SafeLabel,
  tool: SafeLabel,
  kind: SafeLabel,
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  signals: z.array(SafeLabel).max(MAX_SIGNALS).optional(),
  decision: z.enum(["allow", "forward", "deny"]),
  reason: SafeLabel,
  cost: z.number().int().min(0),
  spent: z.number().int().min(0),
  cap: z.number().int().min(0),
  scorer: z.enum(["local", "remote", "remote_fallback", "none"]),
  plan: z.enum(["in_plan", "outside_plan", "plan_expired"]).optional(),
  personAnswer: z.enum(["allow_once", "allow_always", "allow_always_downgraded", "reject", "cancelled", "error"]).optional(),
  /* With WAG: a salted hash of the agent the grant names (16 hex characters). Never the raw id or a token. */
  agentHash: AgentHash.optional(),
  /* 1.0 item 9: the AARM-mapped action class and the stable ID of the rule that decided (closed vocabulary). */
  actionClass: z.enum(["forbidden", "context_deny", "context_allow", "step_up", "defer"]).optional(),
  rule: SafeLabel.optional(),
  timestamp: z.string().datetime(),
});

export const ExportedNoticeSchema = z.strictObject({
  type: z.literal("notice"),
  sessionId: SafeLabel,
  code: z.enum(["unasked_action", "full_access_refused", "session_halted", "cost_pressure", "credential_exposed", "outcome_mismatch", "mcp_changed", "budget_state", "params_changed_after_decision", "ledger_off"]),
  tool: SafeLabel.optional(),
  kind: SafeLabel.optional(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  signals: z.array(SafeLabel).max(MAX_SIGNALS).optional(),
  action: z.enum(["warn", "halt", "refuse"]).optional(),
  /* 1.0 item 15: with code cost_pressure. */
  pressure: z.enum(["cap_80", "cost_jump"]).optional(),
  spent: z.number().int().min(0).optional(),
  cap: z.number().int().min(0).optional(),
  /* 1.1: with code credential_exposed, the kind of credential (the rotate list's fixed classes). */
  credential: z.enum(CREDENTIAL_CLASSES as unknown as [CredentialClass, ...CredentialClass[]]).optional(),
  /* 1.1: with code outcome_mismatch, the turn's number and its unresolved failed steps. Counts only. */
  turn: z.number().int().min(1).optional(),
  unresolved: z.number().int().min(0).optional(),
  /* 1.2: with code mcp_changed, the tainting change and the server's and tool's labels. Labels only. */
  mcpChange: z.enum(["server_added", "server_changed", "tool_added"]).optional(),
  server: McpLabel.optional(),
  mcpTool: McpLabel.optional(),
  /* 1.2: with code budget_state, why the budget state file could not be used. A fixed code, never the path. */
  budgetProblem: z.enum(["unreadable", "corrupt", "wrong_version", "unwritable", "locked", "missing", "full"]).optional(),
  timestamp: z.string().datetime(),
});

export const ExportedEventSchema = z.discriminatedUnion("type", [ExportedDecisionSchema, ExportedNoticeSchema]);

export type ExportedDecisionEvent = z.infer<typeof ExportedDecisionSchema>;
export type ExportedNoticeEvent = z.infer<typeof ExportedNoticeSchema>;
export type ExportedEvent = z.infer<typeof ExportedEventSchema>;

export type EventSink = (event: ExportedEvent) => void | Promise<void>;

export function sanitizeSessionId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "session";
}

/* Environment variable holding the shared secret the viewer's agent-side routes expect
   (POST /api/approvals, GET /api/approvals/<run>, POST /api/decisions). burgee sends it as a bearer
   token and removes it from the agent's environment, so the agent never sees it. */
export const AGENT_TOKEN_ENV = "BURGEE_AGENT_TOKEN";

/* A bearer token, or a function that returns a current one (a WAG-derived access token). A function that returns
   undefined means "no usable token": the approval handler then answers "reject" and the event sink sends nothing. */
export type TokenSource = string | undefined | (() => Promise<string | undefined>);

async function authHeaders(source: TokenSource): Promise<Record<string, string> | undefined> {
  if (typeof source === "function") {
    const t = await source();
    return t ? { authorization: `Bearer ${t}` } : undefined;
  }
  return source ? { authorization: `Bearer ${source}` } : {};
}

/* A copy of env without the agent token (and without any other named secrets, such as the WAG grant), for starting the agent. */
export function agentEnv(env: NodeJS.ProcessEnv = process.env, alsoRemove: readonly string[] = []): NodeJS.ProcessEnv {
  const rest: NodeJS.ProcessEnv = { ...env };
  const secret = [AGENT_TOKEN_ENV, ...alsoRemove];
  for (const name of secret) delete rest[name];
  /* Windows finds a variable under any casing, and this copy keeps the casing it was set with. */
  if (process.platform === "win32") for (const k of Object.keys(rest)) if (secret.some((n) => n.toUpperCase() === k.toUpperCase())) delete rest[k];
  return rest;
}

/* What the sink sends (events.format, events.include in burgee.json). Default: burgee's own schema, every event. */
export type SinkOptions = {
  format?: "burgee" | "ocsf";
  productVersion?: string;
  include?: { decisions?: readonly ("allow" | "forward" | "deny")[]; minTier?: 1 | 2 | 3; notices?: boolean };
};

/* True when the include filter lets this event through. An event with no tier passes a minTier filter only when it is
   a refusal or a notice (fail toward sending). */
export function includes(event: ExportedEvent, inc: SinkOptions["include"]): boolean {
  if (!inc) return true;
  if (event.type === "notice") return inc.notices !== false;
  if (inc.decisions && !inc.decisions.includes(event.decision)) return false;
  if (inc.minTier !== undefined && (event.tier ?? (event.decision === "deny" ? 3 : 0)) < inc.minTier) return false;
  return true;
}

export function httpEventSink(
  url: string,
  timeoutMs = 2000,
  fetchImpl: typeof fetch = fetch,
  token: TokenSource = process.env[AGENT_TOKEN_ENV],
  options: SinkOptions = {},
): EventSink {
  return async (event) => {
    const safe = ExportedEventSchema.parse(event);
    if (!includes(safe, options.include)) return;
    const body = options.format === "ocsf" ? toOcsf(safe, options.productVersion ?? "0.0.0") : safe;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const auth = await authHeaders(token);
      if (!auth) return;
      await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...auth },
        body: JSON.stringify(body),
        redirect: "error",
        signal: controller.signal,
      });
    } catch {
      /* Telemetry never blocks or fails the gate. */
    } finally {
      clearTimeout(timer);
    }
  };
}

type ApprovalAnswer = "allow_once" | "allow_always" | "reject" | "cancelled";

function asAnswer(value: unknown): ApprovalAnswer | undefined {
  return value === "allow_once" || value === "allow_always" || value === "reject" || value === "cancelled" ? value : undefined;
}

export type RemoteApprovalOptions = {
  /* Bearer token for the approval server, or a function that returns a current one (WAG mode).
     Defaults to the BURGEE_AGENT_TOKEN environment variable. */
  token?: TokenSource;
  /* How often to ask the status URL while a person has not answered yet. */
  pollMs?: number;
  /* Called once when the server says the request is waiting, with the id a reviewer answers. */
  onPending?: (id: string) => void;
  /* #242: answer { outcome, reviewer? } instead of the bare outcome, where reviewer is the 16-hex label the server sent
     back with the answer (the viewer's reviewer label). Anything else in that field is dropped. */
  withReviewer?: boolean;
};

/* A 16-hex reviewer label (#242), or undefined. Fixed shape, so no name or other text fits. */
function asReviewer(value: unknown): string | undefined {
  return typeof value === "string" && /^[0-9a-f]{16}$/.test(value) ? value : undefined;
}

type ApprovalPromptOut = {
  sessionId: string;
  tool: string;
  kind: string;
  tier: 1 | 2 | 3;
  signals: readonly Signal[];
  cost: number;
  spent: number;
  cap: number;
  /* Opt-in (approvals.display, ADR 0021): the display line for the operation the gate will answer, bound to the decision
     by paramsTag. Sent only when present; without it the body is the closed set above (ADR 0004). */
  display?: ApprovalDisplay;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/* Sends a tier 2 question to a remote approval server and waits for the answer.
   The server may answer at once ({ outcome }) or with 202 { status: "pending", id, statusUrl }; then
   burgee polls statusUrl (same origin as url only) until { status: "resolved", outcome } arrives.
   Anything else, including a timeout, a network error, or a non-2xx answer, is "reject".
   With withReviewer, the answer is { outcome, reviewer? } and carries the reviewer label sent with it (#242); a
   "reject" burgee made itself (timeout, error) never has one. With a display line (ADR 0021) it also carries the
   approval id the server gave, and the server must send back the paramsTag it was given: a missing or different one
   is "reject", so an answer never counts for a request other than the one the reviewer read. */
export function remoteApprovalHandler(
  url: string,
  timeoutMs: number | undefined,
  fetchImpl: typeof fetch | undefined,
  options: RemoteApprovalOptions & { withReviewer: true },
): (prompt: ApprovalPromptOut) => Promise<{ outcome: ApprovalAnswer; reviewer?: string; approval?: string }>;
export function remoteApprovalHandler(
  url: string,
  timeoutMs?: number,
  fetchImpl?: typeof fetch,
  options?: RemoteApprovalOptions,
): (prompt: ApprovalPromptOut) => Promise<ApprovalAnswer>;
export function remoteApprovalHandler(
  url: string,
  timeoutMs = 14_400_000,
  fetchImpl: typeof fetch = fetch,
  options: RemoteApprovalOptions = {},
): (prompt: ApprovalPromptOut) => Promise<ApprovalAnswer | { outcome: ApprovalAnswer; reviewer?: string; approval?: string }> {
  const ask = remoteApprovalAsk(url, timeoutMs, fetchImpl, options);
  return options.withReviewer ? ask : async (prompt) => (await ask(prompt)).outcome;
}

function remoteApprovalAsk(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch,
  options: RemoteApprovalOptions,
): (prompt: ApprovalPromptOut) => Promise<{ outcome: ApprovalAnswer; reviewer?: string; approval?: string }> {
  const reject = { outcome: "reject" as const };
  const token = options.token ?? process.env[AGENT_TOKEN_ENV];
  const pollMs = options.pollMs ?? 5000;
  const onPending = options.onPending ?? ((id: string) => process.stderr.write(`burgee: tier 2 approval waiting for a reviewer (id ${id})\n`));
  return async (prompt) => {
    /* ADR 0021: the paramsTag this request was sent with, which the answer must carry back; and the approval id. */
    const sentDisplay = prompt.display ? wireDisplay(prompt.display) : undefined;
    const sentTag = sentDisplay?.paramsTag;
    let approval: string | undefined;
    const answered = (outcome: ApprovalAnswer | undefined, reviewer: unknown, tag: unknown): { outcome: ApprovalAnswer; reviewer?: string; approval?: string } => {
      if (sentTag !== undefined && tag !== sentTag) return { outcome: "reject", ...(approval ? { approval } : {}) };
      const label = outcome ? asReviewer(reviewer) : undefined;
      return { outcome: outcome ?? "reject", ...(label ? { reviewer: label } : {}), ...(sentDisplay && approval ? { approval } : {}) };
    };
    const controller = new AbortController();
    const deadline = Date.now() + timeoutMs;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      /* No usable token in WAG mode: refuse without asking (never fall back to the static token or to no auth). */
      const auth = await authHeaders(token);
      if (!auth) return reject;
      const headers = { "content-type": "application/json", ...auth };
      const res = await fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          sessionId: sanitizeSessionId(prompt.sessionId),
          tool: prompt.tool,
          kind: prompt.kind,
          tier: prompt.tier,
          signals: [...prompt.signals],
          cost: prompt.cost,
          spent: prompt.spent,
          cap: prompt.cap,
          ...(sentDisplay ? { display: sentDisplay } : {}),
        }),
        /* The token goes, and an answer is read, only from the address the person set. */
        redirect: "error",
        signal: controller.signal,
      });
      if (!res.ok) return reject;
      const data = (await res.json()) as { outcome?: unknown; status?: unknown; id?: unknown; statusUrl?: unknown; reviewer?: unknown; paramsTag?: unknown };
      if (typeof data.id === "string" && UUID.test(data.id)) approval = data.id;
      const immediate = asAnswer(data.outcome);
      if (immediate) return answered(immediate, data.reviewer, data.paramsTag);
      if (res.status !== 202 || data.status !== "pending" || typeof data.statusUrl !== "string") return reject;

      const base = new URL(url);
      const statusUrl = new URL(data.statusUrl, base);
      /* Never send the token to another host. */
      if (statusUrl.origin !== base.origin) return reject;
      /* Only an id in its fixed shape is shown: this text is the server's and goes to the person's terminal. */
      if (approval) onPending(approval);

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, deadline - Date.now()))));
        if (Date.now() >= deadline) break;
        /* Ask for a current token on each poll: a WAG access token is short-lived and may be renewed while a person decides. */
        const pollAuth = await authHeaders(token);
        if (!pollAuth) return reject;
        const poll = await fetchImpl(statusUrl, { headers: pollAuth, redirect: "error", signal: controller.signal });
        if (!poll.ok) return reject;
        const state = (await poll.json()) as { status?: unknown; outcome?: unknown; reviewer?: unknown; paramsTag?: unknown };
        if (state.status === "pending") continue;
        return answered(asAnswer(state.outcome), state.reviewer, state.paramsTag);
      }
      /* Timed out: still a reject burgee made itself (no reviewer label), but name the approval it waited on (ADR 0021). */
      return { outcome: "reject", ...(sentDisplay && approval ? { approval } : {}) };
    } catch {
      return reject;
    } finally {
      clearTimeout(timer);
    }
  };
}
