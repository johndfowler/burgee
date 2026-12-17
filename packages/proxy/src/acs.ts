/* burgee acs: a Guardian for the OWASP Agent Control Standard (ACS), specification v0.1.0 (release 0.1.6). Experimental.
   An agent host with an ACS adapter (the reference adapters cover Claude Code, Codex, Cursor, NVIDIA NAT) asks this
   Guardian before each step over JSON-RPC 2.0 on HTTP; burgee scores the step with the same core it uses for fx and
   answers allow, ask, or deny.

   What is here, by spec section (docs/acs.md has the full list and the open questions):
     - handshake/hello (§4): ClientHello in, ServerHello out. on_decision_failure is "deny" (decision D-036).
     - HMAC-SHA256 signatures (§10) over the RFC 8785 (JCS) form of the envelope without its signature, under a
       per-session key: HKDF-SHA256, no salt, info = metadata.session_id as sent, 32 bytes, from a configured secret
       named by key_id. Node built-ins only (node:crypto hkdfSync, createHmac, timingSafeEqual).
     - Replay protection (§10.3): timestamp within the skew window, request_id unique per session, nonce unique in a
       sliding window. Error codes from §17.1.
     - The audit chain (§8): one ContextEntry per content-bearing step, entry_hash per §8.2, the head published as
       chain_hash on every such response, covered by the response signature.
     - system/ping (§13): always allow, unsigned, never chained.
     - No MODIFY (§6.5): any modify becomes deny with reason_codes ["modify_unsupported"] and an audit event. ASK to a
       client that cannot answer one becomes deny with ["approver_unavailable"] (§9.2).
   Not a conformance claim: ACS conformance is self-declared and nobody verifies it in v0.1.0. ServerHello accepts no
   profile (profiles_accepted: []).
   Deterministic: no model, no network beyond the socket it answers on; the clock is passed in. Fail closed: anything
   unexpected while deciding a step denies it. */
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import {
  ackHandBack, claimOf, decide, decidingRule, emptySession, formatBudgetHandBack, isDelete, isTainted, learnToolCall,
  learnToolResult, mapToolCall, MAX_CLAIM, newBudget, newTurn, noRetries, noteTurnStep, outcomeMismatch, refund,
  retryAllowed, retryAttempt, retryRefused, retryRule, retryRules, REASON_TEXT, score, spend, turnSummary,
  type BudgetConfig, type BudgetState, type Claim, type PolicyConfig, type Reason, type Retries, type SessionView,
  type Signal, type ToolCallFacts, type TurnState,
} from "./core/index.js";
import { gateStep } from "./gate-step.js";
import { fsRealpath, type Preset, type Realpath, type Scopes } from "./scopes.js";

export const ACS_VERSION = "0.1.0";
export const ACS_DEFAULT_SKEW_MS = 300_000;
export const ACS_DEFAULT_TIMEOUT_MS = 5_000;
export const ACS_DEFAULT_IDLE_MS = 3_600_000;
export const ACS_MAX_BODY_BYTES = 1_048_576;
export const ACS_MAX_DEPTH = 64;
export const ACS_MIN_SECRET_BYTES = 32;
const MAX_SESSIONS = 1000;
const MAX_SEEN = 10_000;
const MAX_PENDING = 1000;

/* §17 and §17.1 error codes. */
export const ACS_ERRORS = {
  PARSE_ERROR: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL_ERROR: -32603,
  SESSION_REFUSED: -32000, UNSUPPORTED_VERSION: -32001, PROVENANCE_REQUIRED: -32002, CAPABILITY_NOT_NEGOTIATED: -32003,
  SIGNATURE_INVALID: -32004, REPLAY_DETECTED: -32005, TIMESTAMP_OUT_OF_WINDOW: -32006, CHAIN_MISMATCH: -32007,
} as const;

/* The steps this Guardian evaluates. Any other method a client offers is left out of methods_evaluated, so the client
   knows it is not covered (handshake.json), and a request for it is refused with -32003. */
export const ACS_EVALUATED: readonly string[] = [
  "steps/sessionStart", "steps/agentTrigger", "steps/turnStart", "steps/userMessage", "steps/agentResponse",
  "steps/toolCallRequest", "steps/toolCallResult", "steps/subagentStart", "steps/subagentStop", "steps/turnEnd",
  "steps/sessionEnd", "system/ping",
];
/* Steps whose answer cannot change anything (hooks.md: not decision-eligible). Always allow, even in a stopped session. */
const AUDIT_ONLY = new Set(["steps/subagentStop", "steps/turnEnd", "steps/sessionEnd"]);
/* Hosts whose ACS adapter cannot hold a tool call for a person (the Codex adapter turns an ask into a deny). §9.2: the
   Guardian substitutes instead of sending an ask. Matched on metadata.platform, which the adapter signs. */
export const ACS_ASK_INCAPABLE_PLATFORMS: readonly string[] = ["codex"];

export type AcsDecision = "allow" | "deny" | "ask" | "modify" | "defer";

/* An audit event: labels, codes, counts, and identifiers the host sent (session_id, request_id). Never a command, a
   path, tool output, or a message. */
export type AcsAudit = Record<string, unknown> & { event: string };

export type AcsGuardianOptions = {
  /* key_id -> secret. Each secret at least ACS_MIN_SECRET_BYTES bytes. */
  secrets: ReadonlyMap<string, Uint8Array>;
  policy: PolicyConfig;
  preset: Preset;
  scopes: Scopes;
  routineCommands: readonly string[];
  allowFullAccess?: boolean;
  /* Paths changing which is tier 3 (burgee's own settings file). */
  protectedPaths?: readonly string[];
  /* Workspace root when a session never says (metadata.cwd). */
  cwd?: string;
  realpath?: Realpath;
  now?: () => number;
  skewWindowMs?: number;
  idleMs?: number;
  timeoutMs?: number;
  /* No session can answer an ask (every ask becomes deny, approver_unavailable). */
  noAsk?: boolean;
  askIncapablePlatforms?: readonly string[];
  /* Seconds a person has to answer an ask (ask_details.timeout_seconds). */
  askTimeoutSeconds?: number;
  version?: string;
  onAudit?: (e: AcsAudit) => void;
};

export type AcsAnswer = { status: number; body: unknown };

/* ---- RFC 8785 (JCS) canonical JSON. Not cryptography: the byte form the signature and the chain hash cover. ----
   For values from JSON.parse this is: object members sorted by UTF-16 code units (the default sort of JavaScript
   strings), strings and numbers serialized as ECMAScript JSON.stringify does (RFC 8785 §3.2.2), no whitespace. RFC
   8785 requires I-JSON, so a lone surrogate or a non-finite number has no canonical form and throws. */
export class JcsError extends Error {}
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
export function jcs(v: unknown, depth = 0): string {
  if (depth > ACS_MAX_DEPTH * 2) throw new JcsError("nested too deep");
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new JcsError("non-finite number");
    return JSON.stringify(v);
  }
  if (typeof v === "string") {
    if (LONE_SURROGATE.test(v)) throw new JcsError("lone surrogate");
    return JSON.stringify(v);
  }
  if (Array.isArray(v)) return "[" + v.map((x) => jcs(x, depth + 1)).join(",") + "]";
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return "{" + keys.map((k) => jcs(k, depth + 1) + ":" + jcs(o[k], depth + 1)).join(",") + "}";
  }
  throw new JcsError(`no JSON form for ${typeof v}`);
}

/* ---- §10 signatures ---- */
/* HKDF-SHA256 per §10: no salt (RFC 5869's default, 32 zero bytes, gives the same key as an empty salt), info = the
   session_id string exactly as sent, 32-byte output. */
export function sessionKey(secret: Uint8Array, sessionId: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), Buffer.from(sessionId, "utf8"), 32));
}
/* The container a signature lives in: params for a request, result or error for a response. */
const containerOf = (env: Record<string, unknown>): "params" | "result" | "error" => ("method" in env ? "params" : "error" in env ? "error" : "result");
/* The signed input: JCS of the envelope with its container's signature removed, as UTF-8. */
export function signingInput(env: Record<string, unknown>): Buffer {
  const k = containerOf(env);
  const c = env[k];
  const bare = c && typeof c === "object" && !Array.isArray(c) ? Object.fromEntries(Object.entries(c as Record<string, unknown>).filter(([n]) => n !== "signature")) : c;
  return Buffer.from(jcs({ ...env, [k]: bare }), "utf8");
}
export function signEnvelope<T extends Record<string, unknown>>(env: T, key: Uint8Array, keyId: string): T {
  const mac = createHmac("sha256", key).update(signingInput(env)).digest("base64");
  const k = containerOf(env);
  (env as Record<string, unknown>)[k] = { ...(env[k] as Record<string, unknown>), signature: { algorithm: "HMAC-SHA256", value: mac, key_id: keyId } };
  return env;
}
/* Only the canonical base64 spelling of 32 bytes: a value with surplus padding or set trailing bits is refused, so one
   signature has one spelling. */
const B64_32 = /^[A-Za-z0-9+/]{43}=$/;
export function verifyEnvelope(env: Record<string, unknown>, key: Uint8Array): boolean {
  const c = env[containerOf(env)] as Record<string, unknown> | undefined;
  const sig = c && typeof c === "object" ? (c.signature as Record<string, unknown> | undefined) : undefined;
  if (!sig || typeof sig !== "object" || sig.algorithm !== "HMAC-SHA256" || typeof sig.value !== "string" || !B64_32.test(sig.value)) return false;
  const given = Buffer.from(sig.value, "base64");
  if (given.length !== 32 || given.toString("base64") !== sig.value) return false;
  let input: Buffer;
  try { input = signingInput(env); } catch { return false; }
  return timingSafeEqual(createHmac("sha256", key).update(input).digest(), given);
}

/* ---- §8.2 chain hashing ---- */
export type ContextEntry = { entry_id: string; step_id: string; step_type: string; request_hash: string; timestamp: string; previous_hash?: string; entry_hash?: string };
export function entryHash(entry: ContextEntry, previous: string | undefined): string {
  const { entry_hash: _e, previous_hash: _p, ...body } = entry;
  return createHash("sha256").update(Buffer.from(jcs(body), "utf8")).update(previous ? Buffer.from(previous, "hex") : Buffer.alloc(0)).digest("hex");
}

/* ---- Translating an ACS toolCallRequest into the facts burgee's core scores ----
   Host-neutral: the tool name, the abstract capability, the arguments (each { value }), raw_command. The names below
   are the ones the reference adapters pass through (Claude Code's own tool names, Codex's Bash, exec_command,
   apply_patch, spawn_agent, Cursor's Shell). Anything else is kind "other", which the core scores as an unknown tool. */
const EXECUTE = new Set(["bash", "shell", "exec_command", "local_shell", "run_terminal_cmd", "terminal", "powershell", "run_shell_command"]);
const READ = new Set(["read", "read_file", "notebookread", "view"]);
const EDIT = new Set(["write", "edit", "multiedit", "notebookedit", "write_file", "edit_file", "str_replace_based_edit_tool", "create_file"]);
const SEARCH = new Set(["grep", "glob", "ls", "list_dir", "search", "codebase_search", "file_search", "grep_search"]);
const FETCH = new Set(["webfetch", "websearch", "web_fetch", "web_search"]);
const THINK = new Set(["todowrite", "todoread", "exitplanmode", "think"]);
const SUBAGENT = new Set(["agent", "task", "spawn_agent"]);
const CAPABILITY_KIND: Record<string, string> = {
  "process.execute": "execute", "filesystem.read": "read", "filesystem.write": "edit", "filesystem.delete": "delete",
  "filesystem.move": "move", "network.egress": "fetch",
};
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/* apply_patch (Codex): the files a patch names. "*** Add File:", "*** Update File:", "*** Delete File:", "*** Move to:". */
function patchFiles(patch: string): { deletes: string[]; writes: Array<{ path: string; text: string }> } {
  const deletes: string[] = [], writes: Array<{ path: string; text: string }> = [];
  let cur: { path: string; lines: string[] } | undefined;
  const flush = () => { if (cur) writes.push({ path: cur.path, text: cur.lines.join("\n") }); cur = undefined; };
  for (const line of patch.split("\n", 200_000)) {
    const m = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    if (m) {
      flush();
      if (m[1] === "Delete File") deletes.push(m[2]!.trim());
      else cur = { path: m[2]!.trim(), lines: [] };
      continue;
    }
    if (cur && line.startsWith("+")) cur.lines.push(line.slice(1));
  }
  flush();
  return { deletes, writes };
}

export function factsOfToolCall(payload: unknown): ToolCallFacts | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const p = payload as Record<string, unknown>;
  const tool = p.tool as Record<string, unknown> | undefined;
  const name = tool && typeof tool === "object" ? str(tool.name) : undefined;
  if (!name) return undefined;
  const wrapped = p.arguments;
  if (wrapped !== undefined && (wrapped === null || typeof wrapped !== "object" || Array.isArray(wrapped))) return undefined;
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries((wrapped ?? {}) as Record<string, unknown>)) args[k] = v && typeof v === "object" && !Array.isArray(v) && "value" in v ? (v as { value: unknown }).value : v;
  const lower = name.toLowerCase();
  const raw = str(p.raw_command);
  const cap = str(p.capability);
  if (raw !== undefined || EXECUTE.has(lower) || cap === "process.execute") {
    const cmd = raw ?? (Array.isArray(args.command) ? args.command.map(String).join(" ") : str(args.command) ?? str(args.cmd));
    return { kind: "execute", name, rawInput: { ...args, command: cmd } };
  }
  if (lower === "apply_patch") {
    const text = str(args.input) ?? str(args.patch) ?? str(args.command) ?? "";
    const f = patchFiles(text);
    if (f.deletes.length) return { kind: "delete", name, rawInput: args, locations: f.deletes.map((path) => ({ path })) };
    return { kind: "edit", name, rawInput: args, locations: f.writes.map((w) => ({ path: w.path })), content: f.writes.map((w) => ({ type: "diff", path: w.path, newText: w.text })) };
  }
  if (SUBAGENT.has(lower)) return { kind: "other", name: "subagent", rawInput: args };
  const kind = READ.has(lower) ? "read" : EDIT.has(lower) ? "edit" : SEARCH.has(lower) ? "search" : FETCH.has(lower) ? "fetch"
    : THINK.has(lower) ? "think" : (cap && CAPABILITY_KIND[cap]) ?? "other";
  const path = str(args.file_path) ?? str(args.notebook_path) ?? str(args.path) ?? str(args.target_file);
  return { kind, name, rawInput: args, ...(path ? { locations: [{ path }] } : {}) };
}

/* Text of a tool result, for the output scan: the string leaves of each output value, joined by newlines (a Bash
   tool_response is an object with stdout and stderr). Bounded. */
function outputText(outputs: unknown): string {
  const parts: string[] = [];
  let size = 0;
  const walk = (v: unknown, d: number) => {
    if (size > 2 * 1024 * 1024 || d > 16) return;
    if (typeof v === "string") { parts.push(v); size += v.length; return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, d + 1); return; }
    if (v && typeof v === "object") for (const x of Object.values(v)) walk(x, d + 1);
  };
  if (Array.isArray(outputs)) for (const o of outputs) walk(o && typeof o === "object" ? (o as { value?: unknown }).value : o, 0);
  return parts.join("\n");
}

/* ---- Envelope checks ---- */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEMVER = /^\d+\.\d+\.\d+$/;
const METHOD = /^(steps\/|protocols\/|agbom\/|trace\/|system\/|handshake\/|wrapped:).+$/;
/* RFC 3339 date-time (the JSON Schema "date-time" format). */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const validId = (v: unknown) => typeof v === "string" || (typeof v === "number" && Number.isFinite(v));
function tooDeep(v: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[v, 1]];
  while (stack.length) {
    const [n, d] = stack.pop()!;
    if (n && typeof n === "object") {
      if (d > limit) return true;
      for (const c of Array.isArray(n) ? n : Object.values(n)) stack.push([c, d + 1]);
    }
  }
  return false;
}
/* Why the envelope fails request-envelope.json, or undefined. Checks only what the Guardian relies on, plus the
   schema's additionalProperties: false at the top. */
function envelopeProblem(req: Record<string, unknown>): string | undefined {
  for (const k of Object.keys(req)) if (!["jsonrpc", "method", "id", "params"].includes(k)) return `unknown member ${k}`;
  if (req.jsonrpc !== "2.0") return "jsonrpc is not \"2.0\"";
  if (typeof req.method !== "string" || !METHOD.test(req.method)) return "method is not an ACS method name";
  if (!validId(req.id)) return "id is not a string or number";
  const p = req.params;
  if (!isObj(p)) return "params is not an object";
  if (typeof p.acs_version !== "string" || !SEMVER.test(p.acs_version)) return "params.acs_version is not X.Y.Z";
  if (typeof p.request_id !== "string" || !UUID.test(p.request_id)) return "params.request_id is not a UUID";
  if (typeof p.timestamp !== "string" || !DATE_TIME.test(p.timestamp)) return "params.timestamp is not an RFC 3339 date-time";
  if (p.nonce !== undefined && (typeof p.nonce !== "string" || p.nonce.length < 16 || p.nonce.length > 64)) return "params.nonce is not 16 to 64 characters";
  const m = p.metadata;
  if (!isObj(m)) return "params.metadata is not an object";
  if (typeof m.agent_id !== "string") return "params.metadata.agent_id is not a string";
  if (typeof m.session_id !== "string" || !UUID.test(m.session_id)) return "params.metadata.session_id is not a UUID";
  if (!isObj(p.payload)) return "params.payload is not an object";
  if (p.signature !== undefined && !isObj(p.signature)) return "params.signature is not an object";
  return undefined;
}

/* ---- Session state, in memory. One per ACS session_id. ---- */
type Pending = { tier: 1 | 2 | 3; signals: readonly Signal[]; decision: "allow" | "forward"; reason: Reason; kind: string };
type Session = {
  id: string;
  keyId: string;
  platform?: string;
  askCapable: boolean;
  methods: ReadonlySet<string>;
  cwd?: string;
  lastSeen: number;
  seen: Map<string, number>;
  nonces: Map<string, number>;
  head?: string;
  entries: number;
  memory: SessionView;
  budget: BudgetState;
  retries: Retries;
  deletesInARow: number;
  pending: Map<string, Pending>;
  turn: TurnState;
  turnText?: string;
  turnTextOver?: boolean;
  halted?: Reason;
  ended?: boolean;
};

class AcsError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) { super(message); }
}

export type AcsGuardian = {
  /* Answer one HTTP request body (already size-checked by the caller). */
  handle(body: string): AcsAnswer;
  sessions(): number;
};

export function createGuardian(o: AcsGuardianOptions): AcsGuardian {
  for (const [id, s] of o.secrets) if (s.length < ACS_MIN_SECRET_BYTES) throw new Error(`burgee acs: the secret for key_id "${id}" is ${s.length} bytes; at least ${ACS_MIN_SECRET_BYTES} are required`);
  if (o.secrets.size === 0) throw new Error("burgee acs: no secret configured");
  const now = o.now ?? Date.now;
  const skew = o.skewWindowMs ?? ACS_DEFAULT_SKEW_MS;
  const idle = o.idleMs ?? ACS_DEFAULT_IDLE_MS;
  const version = o.version ?? "0";
  const askIncapable = new Set((o.askIncapablePlatforms ?? ACS_ASK_INCAPABLE_PLATFORMS).map((s) => s.toLowerCase()));
  const realpath = o.realpath ?? fsRealpath;
  const budgetCfg: BudgetConfig = o.policy.budget;
  const sessions = new Map<string, Session>();
  const audit = (e: AcsAudit) => { try { o.onAudit?.(e); } catch { /* an audit sink error changes no decision */ } };
  const onlyKey = o.secrets.size === 1 ? [...o.secrets.keys()][0]! : undefined;

  const evictIdle = (t: number) => {
    for (const [id, s] of sessions) if (t - s.lastSeen > idle) { sessions.delete(id); audit({ event: "session_expired", session_id: id }); }
  };

  /* An error answer. Signed with the session key when the session_id and the secret are known (D-039), unsigned
     otherwise (an unknown key_id, or nothing readable). */
  const errorAnswer = (id: unknown, code: number, message: string, sign?: { key: string; sessionId: string }, data?: Record<string, unknown>, status = 200): AcsAnswer => {
    const env: Record<string, unknown> = { jsonrpc: "2.0", id: validId(id) ? id : null, error: { code, message, ...(data ? { data } : {}) } };
    if (sign) {
      const secret = o.secrets.get(sign.key);
      if (secret) {
        try { signEnvelope(env, sessionKey(secret, sign.sessionId), sign.key); } catch { /* JCS has no form: send unsigned */ }
      }
    }
    return { status, body: env };
  };

  function handle(body: string): AcsAnswer {
    let req: unknown;
    try { req = JSON.parse(body); } catch { return errorAnswer(null, ACS_ERRORS.PARSE_ERROR, "Parse error", undefined, undefined, 400); }
    if (Array.isArray(req)) return errorAnswer(null, ACS_ERRORS.INVALID_REQUEST, "Invalid Request: batching is not supported; send one request at a time");
    if (!isObj(req)) return errorAnswer(null, ACS_ERRORS.INVALID_REQUEST, "Invalid Request: not a JSON-RPC request object");
    const id = req.id;
    const params = isObj(req.params) ? req.params : undefined;
    const meta = params && isObj(params.metadata) ? params.metadata : undefined;
    const sessionId = meta && typeof meta.session_id === "string" ? meta.session_id : undefined;
    const sigObj = params && isObj(params.signature) ? params.signature : undefined;
    const keyId = sigObj && typeof sigObj.key_id === "string" ? sigObj.key_id : undefined;

    /* system/ping (§13): always allow, no signature needed, never chained, never an ACS error. */
    if (req.method === "system/ping" && req.jsonrpc === "2.0" && validId(id)) {
      const echo = params && isObj(params.payload) && typeof params.payload.echo === "string" ? params.payload.echo.slice(0, 256) : "";
      const rid = params && typeof params.request_id === "string" && UUID.test(params.request_id) ? params.request_id : "00000000-0000-0000-0000-000000000000";
      return { status: 200, body: { jsonrpc: "2.0", id, result: { type: "final", acs_version: ACS_VERSION, request_id: rid, decision: "allow", payload: { status: "ok", echo, server_timestamp: new Date(now()).toISOString() } } } };
    }
    /* §10: an unknown key_id gets an unsigned -32004, before anything else, and no other secret is tried. */
    if (keyId !== undefined && !o.secrets.has(keyId)) {
      audit({ event: "refused", code: ACS_ERRORS.SIGNATURE_INVALID, why: "unknown_key_id", ...(sessionId ? { session_id: sessionId } : {}) });
      return errorAnswer(id, ACS_ERRORS.SIGNATURE_INVALID, "SIGNATURE_INVALID: unknown key_id");
    }
    const signKey = keyId ?? onlyKey;
    const sign = signKey !== undefined && sessionId !== undefined ? { key: signKey, sessionId } : undefined;
    if (tooDeep(req, ACS_MAX_DEPTH)) return errorAnswer(id, ACS_ERRORS.INVALID_REQUEST, `Invalid Request: nested deeper than ${ACS_MAX_DEPTH} levels`, sign);
    const problem = envelopeProblem(req);
    if (problem) {
      audit({ event: "refused", code: ACS_ERRORS.INVALID_REQUEST, why: "malformed_envelope", ...(sessionId ? { session_id: sessionId } : {}) });
      return errorAnswer(id, ACS_ERRORS.INVALID_REQUEST, `Invalid Request: ${problem}`, sign);
    }
    const method = req.method as string, p = params!, sid = sessionId!;
    const requestId = p.request_id as string;
    try {
      /* §10: every request but ping carries a valid signature. */
      if (keyId === undefined) throw new AcsError(ACS_ERRORS.SIGNATURE_INVALID, "SIGNATURE_INVALID: the request is not signed");
      if (!verifyEnvelope(req, sessionKey(o.secrets.get(keyId)!, sid))) throw new AcsError(ACS_ERRORS.SIGNATURE_INVALID, "SIGNATURE_INVALID");
      /* §3: the same major version. */
      if ((p.acs_version as string).split(".")[0] !== ACS_VERSION.split(".")[0]) throw new AcsError(ACS_ERRORS.UNSUPPORTED_VERSION, "UNSUPPORTED_VERSION", { supported_versions: [ACS_VERSION] });
      /* §10.3 freshness. */
      const t = now();
      const ts = Date.parse(p.timestamp as string);
      if (!Number.isFinite(ts) || Math.abs(t - ts) > skew) throw new AcsError(ACS_ERRORS.TIMESTAMP_OUT_OF_WINDOW, "TIMESTAMP_OUT_OF_WINDOW", { skew_window_ms: skew });
      evictIdle(t);
      if (method === "handshake/hello") return handshake(id, p, sid, keyId, requestId, t);
      const s = sessions.get(sid);
      if (!s) throw new AcsError(ACS_ERRORS.CAPABILITY_NOT_NEGOTIATED, "CAPABILITY_NOT_NEGOTIATED: no handshake for this session (or it expired)", { method, reason: "no_negotiated_session" });
      if (s.keyId !== keyId) throw new AcsError(ACS_ERRORS.SIGNATURE_INVALID, "SIGNATURE_INVALID: key_id differs from the handshake's");
      if (s.ended) throw new AcsError(ACS_ERRORS.SESSION_REFUSED, "SESSION_REFUSED: the session ended (sessionEnd sealed its chain)", { reason: "session_ended" });
      if (!s.methods.has(method)) throw new AcsError(ACS_ERRORS.CAPABILITY_NOT_NEGOTIATED, "CAPABILITY_NOT_NEGOTIATED", { method });
      admit(s, requestId, p.nonce as string | undefined, t);
      s.lastSeen = t;
      return step(s, id, method, p, requestId);
    } catch (e) {
      if (e instanceof AcsError) {
        audit({ event: "refused", code: e.code, method, session_id: sid, request_id: requestId });
        return errorAnswer(id, e.code, e.message, sign, e.data);
      }
      /* Anything else is a bug: the step gets no decision. The client applies its failure posture, which this Guardian
         declares as deny. */
      audit({ event: "internal_error", method, session_id: sid, request_id: requestId, error: e instanceof JcsError ? "jcs" : "exception" });
      return errorAnswer(id, ACS_ERRORS.INTERNAL_ERROR, "Internal error: the Guardian could not decide this request", sign);
    }
  }

  /* §10.3: a request_id once per session; a nonce once per sliding window (2x the skew window, so an entry the skew
     check relies on is never dropped first). */
  function admit(s: Session, requestId: string, nonce: string | undefined, t: number) {
    if (s.seen.has(requestId)) throw new AcsError(ACS_ERRORS.REPLAY_DETECTED, "REPLAY_DETECTED: request_id already seen in this session");
    if (nonce !== undefined) {
      for (const [n, at] of s.nonces) if (t - at > 2 * skew) s.nonces.delete(n);
      if (s.nonces.has(nonce)) throw new AcsError(ACS_ERRORS.REPLAY_DETECTED, "REPLAY_DETECTED: nonce already seen in this session");
    }
    if (s.seen.size >= MAX_SEEN) for (const [r, at] of s.seen) if (t - at > 2 * skew) s.seen.delete(r);
    if (s.seen.size >= MAX_SEEN) throw new AcsError(ACS_ERRORS.SESSION_REFUSED, "SESSION_REFUSED: too many requests in the replay window", { reason: "replay_window_full" });
    s.seen.set(requestId, t);
    if (nonce !== undefined) s.nonces.set(nonce, t);
  }

  function handshake(id: unknown, p: Record<string, unknown>, sid: string, keyId: string, requestId: string, t: number): AcsAnswer {
    const hello = p.payload as Record<string, unknown>;
    const strings = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string");
    for (const f of ["acs_versions_supported", "methods_implemented", "transports_supported"]) if (!strings(hello[f])) throw new AcsError(ACS_ERRORS.INVALID_PARAMS, `Invalid params: ClientHello ${f} is not a list of strings`);
    if (hello.provenance_producer !== "deterministic" && hello.provenance_producer !== "none") throw new AcsError(ACS_ERRORS.INVALID_PARAMS, "Invalid params: ClientHello provenance_producer is not deterministic or none");
    const major = ACS_VERSION.split(".")[0];
    if (!(hello.acs_versions_supported as string[]).some((v) => SEMVER.test(v) && v.split(".")[0] === major)) throw new AcsError(ACS_ERRORS.UNSUPPORTED_VERSION, "UNSUPPORTED_VERSION", { supported_versions: [ACS_VERSION] });
    if (!(hello.transports_supported as string[]).includes("http")) throw new AcsError(ACS_ERRORS.INVALID_PARAMS, "Invalid params: this Guardian serves plain http on loopback, which the client did not offer");
    const offered = new Set(hello.methods_implemented as string[]);
    const evaluated = ACS_EVALUATED.filter((m) => offered.has(m));
    let s = sessions.get(sid);
    if (s?.ended) throw new AcsError(ACS_ERRORS.SESSION_REFUSED, "SESSION_REFUSED: the session ended (sessionEnd sealed its chain)", { reason: "session_ended" });
    if (s && s.keyId !== keyId) throw new AcsError(ACS_ERRORS.SIGNATURE_INVALID, "SIGNATURE_INVALID: key_id differs from the session's");
    if (!s) {
      if (sessions.size >= MAX_SESSIONS) throw new AcsError(ACS_ERRORS.SESSION_REFUSED, "SESSION_REFUSED: the Guardian holds too many open sessions", { reason: "session_limit" });
      const meta = p.metadata as Record<string, unknown>;
      const platform = typeof meta.platform === "string" ? meta.platform : undefined;
      s = {
        id: sid, keyId, platform, askCapable: !o.noAsk && !(platform && askIncapable.has(platform.toLowerCase())),
        methods: new Set(evaluated), lastSeen: t, seen: new Map(), nonces: new Map(), entries: 0,
        memory: emptySession(), budget: newBudget(), retries: noRetries(), deletesInARow: 0, pending: new Map(), turn: newTurn(),
        ...(typeof meta.cwd === "string" && meta.cwd.startsWith("/") ? { cwd: meta.cwd } : o.cwd ? { cwd: o.cwd } : {}),
      };
      admit(s, requestId, p.nonce as string | undefined, t);
      sessions.set(sid, s);
      audit({ event: "session_open", session_id: sid, ...(platform ? { platform } : {}), ask_capable: s.askCapable, methods_evaluated: evaluated.length });
    } else {
      /* A second handshake for an open session answers again and resets nothing (not the budget, taint, or chain). */
      admit(s, requestId, p.nonce as string | undefined, t);
      s.lastSeen = t;
      s.methods = new Set(evaluated);
    }
    const serverHello = {
      negotiated_version: ACS_VERSION,
      methods_evaluated: evaluated,
      selected_transport: "http",
      signature_algorithms_supported: ["HMAC-SHA256"],
      timeout_config: { default_ms: o.timeoutMs ?? ACS_DEFAULT_TIMEOUT_MS },
      skew_window_ms: skew,
      on_decision_failure: "deny",
      approver_types_supported: ["human"],
      policy_requires_provenance: false,
      profiles_accepted: [] as string[],
    };
    const env = { jsonrpc: "2.0", id, result: serverHello };
    return { status: 200, body: signEnvelope(env, sessionKey(o.secrets.get(keyId)!, sid), keyId) };
  }

  /* §8.2: append this step to the session's chain, return the new head. */
  function chain(s: Session, method: string, requestId: string, p: Record<string, unknown>): string {
    const entry: ContextEntry = {
      entry_id: requestId, step_id: requestId, step_type: method,
      request_hash: createHash("sha256").update(Buffer.from(jcs(p), "utf8")).digest("hex"),
      timestamp: p.timestamp as string,
      ...(s.head ? { previous_hash: s.head } : {}),
    };
    s.head = entryHash(entry, s.head);
    s.entries++;
    return s.head;
  }

  type Verdict = { decision: AcsDecision; reasoning?: string; reason_codes?: string[]; policy_data?: Record<string, unknown>; ask?: string };

  function step(s: Session, id: unknown, method: string, p: Record<string, unknown>, requestId: string): AcsAnswer {
    const meta = p.metadata as Record<string, unknown>;
    /* The workspace is the first working folder the session names (the adapters send metadata.cwd). A later one (Claude
       Code's cwd follows the agent's cd) does not move it. */
    if (!s.cwd && typeof meta.cwd === "string" && meta.cwd.startsWith("/")) s.cwd = meta.cwd;
    const claimed = isObj(meta.session_state) && typeof meta.session_state.chain_hash === "string" ? meta.session_state.chain_hash : undefined;
    const before = s.head;
    const head = chain(s, method, requestId, p);
    let v: Verdict;
    if (claimed !== undefined && claimed !== before) {
      /* §8.6: the agent's view of the chain differs from the Guardian's. */
      v = { decision: "deny", reasoning: "The chain_hash the agent sent does not match the Guardian's chain head.", reason_codes: ["chain_mismatch"] };
    } else {
      try { v = evaluate(s, method, p.payload as Record<string, unknown>, requestId); } catch (e) {
        /* Fail closed: a step burgee could not decide is denied, and the session is treated as tainted. */
        s.memory = { ...s.memory, injected: s.memory.injected ?? "internal_error" };
        audit({ event: "internal_error", method, session_id: s.id, request_id: requestId, error: e instanceof JcsError ? "jcs" : "exception" });
        v = AUDIT_ONLY.has(method) ? { decision: "allow" } : { decision: "deny", reasoning: REASON_TEXT.internal_error, reason_codes: ["internal_error"] };
      }
    }
    v = finalizeVerdict(v, s, method, requestId);
    const result: Record<string, unknown> = {
      type: "final", acs_version: ACS_VERSION, request_id: requestId, decision: v.decision,
      ...(v.reasoning ? { reasoning: v.reasoning } : {}),
      ...(v.reason_codes?.length ? { reason_codes: [...new Set(v.reason_codes)] } : {}),
      ...(v.policy_data ? { policy_data: { burgee: v.policy_data } } : {}),
      ...(v.decision === "ask" ? { ask_details: { approver: { type: "human", id: "host-permission-prompt" }, question: v.ask ?? v.reasoning ?? "Allow this step?", timeout_seconds: o.askTimeoutSeconds ?? 300, timeout_disposition: "deny" } } : {}),
      chain_hash: head,
      metadata: { evaluator: "deterministic", evaluator_version: version },
    };
    if (v.reason_codes?.[0] && v.decision !== "allow") result.policy_references = [{ policy_id: "burgee", policy_version: version, rule_id: String(v.policy_data?.rule ?? `policy.${v.reason_codes[0]}`) }];
    audit({ event: "decision", method, session_id: s.id, request_id: requestId, decision: v.decision, ...(v.reason_codes?.length ? { reason_codes: v.reason_codes } : {}), ...(v.policy_data && typeof v.policy_data.tier === "number" ? { tier: v.policy_data.tier, signals: v.policy_data.signals } : {}), chain_hash: head });
    const env = { jsonrpc: "2.0", id, result };
    return { status: 200, body: signEnvelope(env, sessionKey(o.secrets.get(s.keyId)!, s.id), s.keyId) };
  }

  /* §6.5 and §9.2 substitutions, recorded as audit events. Applied to every verdict on its way out. */
  function finalizeVerdict(v: Verdict, s: Session, method: string, requestId: string): Verdict {
    const out = finalizeDecision(v, { askCapable: s.askCapable, auditOnly: AUDIT_ONLY.has(method) });
    if (out.substituted) audit({ event: "substitution", from: v.decision, to: out.verdict.decision, reason_code: out.substituted, method, session_id: s.id, request_id: requestId });
    return out.verdict;
  }

  function halt(s: Session, reason: Reason, requestId: string) {
    if (s.halted) return;
    s.halted = reason;
    audit({ event: "session_halted", session_id: s.id, request_id: requestId, reason });
  }

  function evaluate(s: Session, method: string, payload: Record<string, unknown>, requestId: string): Verdict {
    if (AUDIT_ONLY.has(method)) return audited(s, method, payload, requestId);
    /* A stopped session refuses every step that can be refused: the agent is told to stop, and a new session starts clean. */
    if (s.halted) return { decision: "deny", reasoning: REASON_TEXT[s.halted], reason_codes: [s.halted] };
    switch (method) {
      case "steps/toolCallRequest": case "steps/subagentStart": return toolCall(s, method, payload, requestId);
      case "steps/toolCallResult": return toolResult(s, payload, requestId);
      case "steps/turnStart": s.turn = newTurn(); s.turnText = undefined; s.turnTextOver = false; return { decision: "allow" };
      case "steps/agentResponse": {
        const text = outputText(Array.isArray(payload.content) ? payload.content : []);
        if (text.length > MAX_CLAIM) { s.turnTextOver = true; s.turnText = undefined; } else { s.turnText = text; s.turnTextOver = false; }
        return { decision: "allow" };
      }
      default: return { decision: "allow" };
    }
  }

  /* turnEnd: the outcome check (1.1): counts of what the turn's steps did, and whether the agent's final message claims
     success while a failed step stayed unresolved. A label on the record; it changes no decision. sessionEnd: seal. */
  function audited(s: Session, method: string, payload: Record<string, unknown>, requestId: string): Verdict {
    if (method === "steps/turnEnd") {
      const summary = turnSummary(s.turn);
      const claim: Claim | undefined = s.turnTextOver ? "unscanned" : s.turnText !== undefined ? claimOf(s.turnText) : undefined;
      const mismatch = outcomeMismatch(summary, claim);
      audit({ event: "turn_outcome", session_id: s.id, request_id: requestId, ...summary, ...(claim ? { claim } : {}), mismatch });
      s.turn = newTurn(); s.turnText = undefined; s.turnTextOver = false;
      return { decision: "allow", ...(mismatch ? { reason_codes: ["outcome_mismatch"] } : {}), policy_data: { turn: summary, ...(claim ? { claim } : {}) } };
    }
    if (method === "steps/sessionEnd") {
      s.ended = true;
      const failures = isObj(payload.summary) && isObj(payload.summary.decision_failures) ? payload.summary.decision_failures : undefined;
      audit({ event: "session_end", session_id: s.id, request_id: requestId, entries: s.entries, spent: s.budget.spent, actions: s.budget.actions, ...(s.halted ? { halted: s.halted } : {}), ...(failures ? { decision_failures: countsOnly(failures) } : {}) });
      return { decision: "allow" };
    }
    return { decision: "allow" };
  }

  function toolCall(s: Session, method: string, payload: Record<string, unknown>, requestId: string): Verdict {
    const facts = method === "steps/subagentStart" ? { kind: "other", name: "subagent", rawInput: { intent_derivation: payload.intent_derivation } } : factsOfToolCall(payload);
    if (!facts) return { decision: "deny", reasoning: REASON_TEXT.malformed_request, reason_codes: ["malformed_request"] };
    const cwd = s.cwd;
    const eff = { routineCommands: o.preset === "strict" ? [] : o.routineCommands, scopes: o.preset === "strict" ? { paths: [], branches: [], hosts: [] } : o.scopes };
    const mapped = mapToolCall(facts, { cwd, routineCommands: eff.routineCommands, hosts: eff.scopes.hosts, session: s.memory, protectedPaths: o.protectedPaths, allowFullAccess: o.allowFullAccess });
    s.memory = learnToolCall(s.memory, facts, { cwd }, mapped);
    const tier = score(mapped.answers).tier;
    const tainted = isTainted(s.memory);
    const { planned: _planned, ...dialed } = gateStep(tier, facts, mapped.signals, { preset: o.preset, scopes: eff.scopes, cwd, realpath, now: now(), tainted });
    const state = s.budget;
    let { decision, reason } = decide(dialed.tier, state, o.policy, s.askCapable, mapped.signals, s.deletesInARow);
    /* A host that cannot hold a step for a person gets no ask, whatever whenNoPerson says (§9.2). */
    if (decision === "forward" && !s.askCapable) { decision = "deny"; reason = "no_person"; }
    /* 1.2 retry tripwire (#168): one more try at a rule refused earlier. At the limit this request is refused and the
       session stops. */
    const limit = o.policy.retriesAfterRefusal;
    let tripped = false;
    if (limit !== null && limit !== undefined) {
      const a = retryAttempt(s.retries, retryRules(dialed.tier, mapped.signals), limit);
      s.retries = a.retries;
      if (a.tripped) { decision = "deny"; reason = "retry_tripwire"; tripped = true; audit({ event: "retry_tripwire", session_id: s.id, request_id: requestId, rule: a.rule, retries: a.count }); }
    }
    const rule = decidingRule(reason, mapped.signals);
    const data: Record<string, unknown> = { tier: dialed.tier, signals: [...mapped.signals], rule, kind: mapped.kind, ...(mapped.attack.length ? { attack: [...mapped.attack] } : {}), ...(tainted ? { tainted: true } : {}), ...(dialed.scoped ? { scoped: true } : {}) };
    if (decision === "deny") {
      /* A refusal of this action starts the retry count for its rule (as at the fx gate: tier 3, nobody to answer, the
         delete tripwire). With a limit of 0 the refusal itself stops the session. */
      if (!tripped && (reason === "tier_3" || reason === "no_person" || reason === "delete_tripwire") && limit !== null && limit !== undefined) {
        const r = retryRefused(s.retries, retryRule(dialed.tier, mapped.signals), limit);
        s.retries = r.retries;
        if (r.tripped) halt(s, "retry_tripwire", requestId);
      }
      if (tripped) halt(s, "retry_tripwire", requestId);
      data.spent = state.spent; data.cap = budgetCfg.cap;
      const codes = [reason, ...(reason === "no_person" && !s.askCapable ? ["approver_unavailable"] : [])];
      return { decision: "deny", reasoning: REASON_TEXT[reason], reason_codes: codes, policy_data: data };
    }
    /* Allowed or sent to a person: the points are spent now (reserved for an ask), and given back if the host later
       reports the call as blocked (toolCallResult exit_status "blocked"). */
    s.budget = spend(state, dialed.tier, budgetCfg);
    s.deletesInARow = isDelete(mapped.signals) ? s.deletesInARow + 1 : 0;
    if (s.pending.size >= MAX_PENDING) s.pending.delete(s.pending.keys().next().value!);
    s.pending.set(requestId, { tier: dialed.tier, signals: mapped.signals, decision, reason, kind: mapped.kind });
    data.spent = s.budget.spent; data.cap = budgetCfg.cap;
    if (decision === "allow") return { decision: "allow", reasoning: REASON_TEXT[reason], reason_codes: [reason], policy_data: data };
    const hand = reason === "budget_hand_back" && dialed.tier !== 3 ? " " + formatBudgetHandBack({ spent: state.spent, actions: state.actions, tier: dialed.tier, cfg: budgetCfg }) : "";
    const reasoning = REASON_TEXT[reason] + hand;
    return { decision: "ask", reasoning, reason_codes: [reason], policy_data: data, ask: `burgee: tier ${dialed.tier} (${rule}). ${reasoning}` };
  }

  /* toolCallResult feeds the post-hoc audit: the output scan (secrets and instructions aimed at the agent taint the
     session, as at the fx gate), the turn's outcome counts, and what a person did with an ask. Always allow (the
     output is not rewritten: no MODIFY) unless the session is stopped. */
  function toolResult(s: Session, payload: Record<string, unknown>, requestId: string): Verdict {
    const ref = typeof payload.request_id_ref === "string" ? payload.request_id_ref : undefined;
    const pend = ref ? s.pending.get(ref) : undefined;
    if (ref && !pend) audit({ event: "unresolved_request_id_ref", session_id: s.id, request_id: requestId, request_id_ref: ref });
    if (ref && pend) s.pending.delete(ref);
    const wasTainted = isTainted(s.memory), hadSecret = s.memory.secretSeen === true;
    s.memory = learnToolResult(s.memory, outputText(payload.outputs), ref);
    if (!hadSecret && s.memory.secretSeen) audit({ event: "taint", session_id: s.id, request_id: requestId, change: "secret_seen" });
    if (!wasTainted && isTainted(s.memory)) audit({ event: "taint", session_id: s.id, request_id: requestId, change: "injection_seen" });
    const status = payload.exit_status;
    const kind = pend?.kind ?? "other";
    if (status === "blocked") {
      /* The call did not run: give its points back. After an ask, that is a person's no: it starts the retry count. */
      if (pend) {
        s.budget = refund(s.budget, pend.tier, budgetCfg);
        if (pend.decision === "forward") {
          const limit = o.policy.retriesAfterRefusal;
          if (limit !== null && limit !== undefined) {
            const r = retryRefused(s.retries, retryRule(pend.tier, pend.signals), limit);
            s.retries = r.retries;
            if (r.tripped) halt(s, "retry_tripwire", requestId);
          }
        }
      }
      s.turn = noteTurnStep(s.turn, { kind, result: "refused" });
    } else {
      /* It ran. After an ask, that is a person's yes: the rule's retry count is cleared, and a budget hand-back is done. */
      if (pend?.decision === "forward") {
        s.retries = retryAllowed(s.retries, retryRule(pend.tier, pend.signals));
        if (pend.reason === "budget_hand_back") s.budget = ackHandBack(s.budget);
      }
      s.turn = noteTurnStep(s.turn, { kind, result: status === "success" ? "completed" : "failed" });
    }
    return { decision: "allow", ...(isTainted(s.memory) || s.memory.secretSeen ? { policy_data: { tainted: isTainted(s.memory), secret_seen: s.memory.secretSeen === true } } : {}) };
  }

  return { handle, sessions: () => sessions.size };
}

/* Counts only: a decision_failures map with anything that is not a small whole number dropped. */
function countsOnly(m: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(m)) if (/^[a-z_]{1,40}$/.test(k) && typeof v === "number" && Number.isInteger(v) && v >= 0) out[k] = v;
  return out;
}

/* §6.5: this Guardian does not implement MODIFY, so a modify is a deny with reason_codes ["modify_unsupported"] naming
   the intended change. §9.2: an ask to a client that cannot route one is a deny with ["approver_unavailable"]. A defer
   is never produced; one would be a deny too (no resolution path). At an audit-only step every answer is allow. */
export function finalizeDecision<V extends { decision: AcsDecision; reasoning?: string; reason_codes?: string[] }>(v: V, ctx: { askCapable: boolean; auditOnly: boolean }): { verdict: V; substituted?: "modify_unsupported" | "approver_unavailable" | "defer_unsupported" | "audit_only" } {
  if (ctx.auditOnly && v.decision !== "allow") return { verdict: { ...v, decision: "allow" }, substituted: "audit_only" };
  if (v.decision === "modify") return { verdict: { ...v, decision: "deny", reasoning: `burgee does not rewrite steps, so the intended change was not applied and the step is refused. Intended: ${v.reasoning ?? "(no reason given)"}`, reason_codes: ["modify_unsupported", ...(v.reason_codes ?? [])] }, substituted: "modify_unsupported" };
  if (v.decision === "defer") return { verdict: { ...v, decision: "deny", reason_codes: ["defer_unsupported", ...(v.reason_codes ?? [])] }, substituted: "defer_unsupported" };
  if (v.decision === "ask" && !ctx.askCapable) return { verdict: { ...v, decision: "deny", reasoning: `Needs a person, and this agent host cannot hold a step for one. ${v.reasoning ?? ""}`.trim(), reason_codes: ["approver_unavailable", ...(v.reason_codes ?? [])] }, substituted: "approver_unavailable" };
  return { verdict: v };
}

/* ---- Bind address ---- */
/* Loopback only, unless the operator passes --allow-remote-bind: HMAC authenticates, it does not encrypt. */
export function isLoopback(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  return h === "localhost" || h === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === "::ffff:127.0.0.1";
}
