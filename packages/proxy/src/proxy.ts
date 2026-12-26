/* The gate. It sits between an Agent Client Protocol (ACP) client (your editor, or the terminal) and an
   ACP agent (fx, or any other). Every message passes through unchanged except one:
   the agent's session/request_permission request. burgee scores it and then
     - tier 1, within budget  -> answers "allow once" itself
     - tier 2, within budget  -> forwards it to the client, so a person decides
     - tier 3, or over budget -> answers "reject" itself
     - past budget.handBackAt of the cap (default 0.8), the next tier 1 or 2 call goes to a person once, with a spend
       summary (budget_hand_back), on the same forward path as the plan's hand-back
   Framing uses the ACP TypeScript SDK's ndJsonStream; message shapes are the SDK's types.
   Everything the gate does not understand passes through untouched, so ACP extensions keep working.
   0.2.0 adds four guards around that seam:
     - session memory: files the agent wrote and aliases it defined, so running them later is scored on their contents
     - full-access refusal: a session that starts in, or switches to, a mode that skips permission questions is stopped
     - unasked-action audit: a tool call that runs without a permission request is scored after the fact; risky ones are
       reported, and the riskiest stop the session
     - changed-inputs check: a tool call the gate let run (or a person allowed) whose later tool call notification
       carries different inputs (rawInput) is reported the same way (params_changed_after_decision), and its outcome is
       never recorded as the outcome of that decision
     - a delete tripwire: too many deletes in a row and further deletes are refused
     - a retry tripwire (opt-in, tripwire.retriesAfterRefusal): too many tries at an action that hits a rule that refused
       it, and the session stops (retry_tripwire)
   A declared plan (optional) adds (just-in-time, task-scoped permission): each call is checked against a short list of
   allowed actions for the task; a call outside it is handed back to a person with a plain summary (return_to_user),
   too many such calls stop the session (drift_exhausted), and a drift summary is kept per session. The plan may come
   from a signed intent token (intent-token.ts), verified once at start and bound to the first session; it can only
   narrow what burgee.json allows.
   A self-check (optional, integrity.ts) runs before each decision: when burgee's own settings or program files changed
   after it started, every session is stopped and every later request and prompt is refused (fail closed).
   MCP pinning (1.2, mcp.pin "session", on by default): each session's first MCP server list (session/new, load, or
   resume) and each server's first tools/list seen over the connection (MCP over ACP, mcp/message) are pinned; a server
   added or changed, or a tool added, later in the session taints it (it runs as if the preset were strict), with a
   signed context record per change (labels only). Names only, never descriptions or behavior.
   Budget v2 (1.2, opt-in, budget.stateFile; budget-state.ts): the budget lives in a local state file, so it survives a
   restart. A step that costs points reserves them in the file (re-checked against the cap under the file's lock) before
   it is allowed or sent to a person, settles when its result arrives, and is released when it never ran. A file burgee
   cannot use refuses every call that costs points (budget_state). Left out or null: the budget stays in memory.
   An exception while scoring or learning a step also fails closed: that one step is refused (reason internal_error,
   tier 3), the session's taint only goes on, and the gate keeps answering later requests. Only the thrown value's class
   name is reported; its message and stack can carry the command, so they are never printed or recorded. */
import { createHmac, randomBytes } from "node:crypto";
import { context, trace } from "@opentelemetry/api";
import { z } from "zod";
import type { AnyMessage, RequestPermissionRequest, RequestPermissionResponse, PermissionOption, Stream } from "@agentclientprotocol/sdk";
import { CLIENT_METHODS, AGENT_METHODS } from "@agentclientprotocol/sdk";
import { actionClass, decidingRule, noRetries, retryAttempt, retryRefused, retryAllowed, retryRule, retryRules, type Retries, ackHandBack, decide, driftCount, formatBudgetHandBack, driftSummary, emptyDrift, formatHandBack, handBack, noteDrift, emptySession, isDelete, isFullAccessMode, isTainted, learnToolCall, noteInternalError, learnToolResult, learnToolRun, mapToolCall, exposureList, type CredentialClass, claimOf, newTurn, noteTurnStep, outcomeMismatch, turnSummary, MAX_CLAIM, type Claim, type TurnState, type TurnStep, type TurnSummary, newBudget, newPressure, costPressure, refund, score, spend, toolLabel, REASON_TEXT, type BudgetState, type CostPressure, type PressureState, type DriftState, type DriftSummary, type HandBack, type Plan, type PlanCode, type Reason, type SessionView, type Signal, type ToolCallFacts, learnMcpServers, learnMcpTools, mcpToolAdded, MCP_TAINTING, type McpChangeRecord } from "./core/index.js";
import { budgetOf, effectiveOf, handBackOf, planOf, policyOf, type GateConfig } from "./config.js";
import { combinePlans, intentIdOf, type IntentResult } from "./intent-token.js";
import { gateStep } from "./gate-step.js";
import { fsRealpath, type Realpath } from "./scopes.js";
import { recordDecision, recordDrift, recordIntent, recordNotice, recordPersonAnswer, startDecisionSpan } from "./telemetry.js";
import type { RemoteScorer } from "./remote.js";
import { sanitizeSessionId, type EventSink, type ExportedEvent } from "./event-sink.js";
import { approvalText, fullActionOf, type PersonAnswerCode } from "./status.js";
import { buildApprovalDisplay, type ApprovalDisplay } from "./approval-display.js";
import type { AgentIdentity } from "./wag.js";
import { canonicalJson, receiptIdentity, TURN_STOPS, type Ledger, type TurnStop } from "./ledger.js";
import type { SelfChange } from "./integrity.js";
import { BudgetStateError, type BudgetStateProblem, type BudgetStore } from "./budget-state.js";

/* Only what the gate reads is checked. Loose objects: agents add fields (fx adds toolCall.name). */
const PermissionParams = z.looseObject({
  sessionId: z.string(),
  toolCall: z.looseObject({
    toolCallId: z.string(),
    kind: z.string().nullish(),
    title: z.string().nullish(),
    name: z.string().nullish(),
    rawInput: z.unknown().optional(),
    locations: z.array(z.looseObject({ path: z.unknown().optional() })).nullish(),
    content: z.array(z.unknown()).nullish(),
  }),
  options: z.array(z.looseObject({ optionId: z.string(), kind: z.string(), name: z.string().optional() })).min(1),
});

export type GateEvent = {
  sessionId: string;
  tool: string;
  kind: string;
  tier?: 1 | 2 | 3;
  decision: "allow" | "forward" | "deny";
  reason: Reason;
  spent: number;
  cap: number;
  /* True when a declared scope moved this step from tier 2 to tier 1. */
  scoped?: boolean;
  /* With a declared plan: whether this call was inside it (in_plan), outside it (outside_plan), or the plan had expired. */
  plan?: PlanCode;
  /* With a plan: the call was handed back to a person (return_to_user), or drifted once too often (exhausted). */
  handBack?: Exclude<HandBack, "none">;
  /* The signals behind the tier, and the MITRE ATT&CK technique IDs they can be evidence of (empty when none fits). */
  signals?: Signal[];
  attack?: string[];
};

/* Something the gate noticed outside a permission request. Fixed codes only. */
export type GateNotice = {
  sessionId: string;
  code: "unasked_action" | "full_access_refused" | "session_halted" | "cost_pressure" | "credential_exposed" | "outcome_mismatch" | "mcp_changed" | "budget_state" | "params_changed_after_decision";
  tool?: string;
  kind?: string;
  tier?: 1 | 2 | 3;
  signals?: Signal[];
  /* For unasked_action and params_changed_after_decision: "warn" (reported) or "halt" (the session was stopped). */
  action?: "warn" | "halt" | "refuse";
  /* For cost_pressure (1.0 item 15): which pressure point, and the budget's points after the step. Counts only. */
  pressure?: CostPressure;
  spent?: number;
  cap?: number;
  /* For credential_exposed (1.1, the rotate list): the kind of credential the session saw for the first time. */
  credential?: CredentialClass;
  /* For outcome_mismatch (1.1, the outcome check): the turn's number and its unresolved failed steps. Counts only. */
  turn?: number;
  unresolved?: number;
  /* For mcp_changed (1.2, MCP pinning): the tainting change and the server's and tool's labels (mcpLabel: a short plain
     name, else "other"). Never an identity, a command, an environment value, or a header. */
  mcpChange?: McpTaintingChange;
  server?: string;
  mcpTool?: string;
  /* For budget_state (1.2, budget v2): why the budget state file could not be used. A fixed code, never the path. */
  budgetProblem?: BudgetStateProblem;
};

/* The MCP pinning changes that taint a session, and so get a notice (a removal is recorded only). */
export type McpTaintingChange = "server_added" | "server_changed" | "tool_added";

/* One prompt turn's outcome summary (1.1, ADR 0020): counts of the steps that ended in the turn, how it stopped, and
   with claimCheck "phrases" the claim code. mismatch: the final message read as done while a failed step stayed
   unresolved. Counts and fixed codes only; never the prompt or the agent's text. */
export type TurnReport = TurnSummary & { sessionId: string; turn: number; stop: TurnStop; claim?: Claim; mismatch: boolean };

/* The rotate list for one session (1.1): which kinds of credential its steps read or printed, and how many steps each.
   Fixed classes and counts only. burgee revokes nothing. */
export type ExposureReport = { sessionId: string; credentials: Array<{ credential: CredentialClass; count: number }>; halted: boolean };

/* Where an internal error was caught. Fixed codes only. */
export type InternalErrorSite = "permission" | "tool_call_update" | "fs_read" | "fs_write" | "read_result" | "mcp_list";
/* An exception the gate caught while scoring or learning (fail closed). errorClass is the thrown value's class name
   (for example "RangeError"), never its message or stack. */
export type GateInternalError = { sessionId?: string; where: InternalErrorSite; errorClass: string };

/* The class name of a thrown value, for logs: never its message or stack, which can carry the command text. */
export function errorClassOf(e: unknown): string {
  let n: unknown;
  try { n = e instanceof Error ? (e.constructor?.name || e.name) : e === null ? "null" : typeof e; } catch { n = undefined; }
  return typeof n === "string" && /^[A-Za-z0-9_$]{1,64}$/.test(n) ? n : "unknown";
}

export type ApprovalPrompt = {
  sessionId: string;
  tool: string;
  kind: string;
  tier: 1 | 2 | 3;
  signals: readonly Signal[];
  cost: number;
  spent: number;
  cap: number;
  /* The approval request in plain words, starting with "🚩 burgee". Built from fixed codes only (never the command
     or a path), so it is safe to show anywhere. The remote approval webhook does not send it; its body stays closed-set. */
  message?: string;
  /* Only with approvalDisplay on (ADR 0021): the display line for this operation, bound by paramsTag. */
  display?: ApprovalDisplay;
};

/* A person's answer to a tier 2 step (or "cancelled" when the connection closed first). */
export type GateAnswer = { sessionId: string; tool: string; tier: 1 | 2 | 3; answer: PersonAnswerCode; spent: number; cap: number };

export type ApprovalOutcome = "allow_once" | "allow_always" | "reject" | "cancelled";

export type GateOptions = {
  config: GateConfig;
  /* Is there a person on the client side who can answer? false in CI. */
  personAvailable?: boolean;
  remote?: RemoteScorer;
  /* Optional remote/durable Tier-2 approval handler (e.g. the viewer's token-protected Workflow approvals).
     It may answer the bare outcome, or { outcome, reviewer } where reviewer is the 16-hex label of the credential that
     answered (#242); the ledger records that label on the decision, and drops any other value. */
  approvalHandler?: (prompt: ApprovalPrompt) => Promise<ApprovalOutcome | { outcome: ApprovalOutcome; reviewer?: string; approval?: string }>;
  /* Opt-in (approvals.display; ADR 0021). Off by default, so the approval handler gets labels only (ADR 0004). On: the
     handler's prompt also carries a display line for the operation the gate will answer (the editor prompt's Runs,
     Target and Rule parts, from the exact rawInput it decided on), bound by paramsTag; the ledger writes its keyed hash
     and the approval id, never the text. It never changes a decision or a tier. */
  approvalDisplay?: boolean;
  /* Optional non-blocking sink for closed-set decision and notice events (e.g. the viewer's POST /api/decisions). */
  eventSink?: EventSink;
  /* Default working directory when the session did not name one. */
  cwd?: string;
  /* Called for every decision (the CLI prints a one-line summary to stderr). */
  onDecision?: (e: GateEvent) => void;
  /* Called for every notice: an action that ran without asking, a refused full-access mode, a stopped session. */
  onNotice?: (n: GateNotice) => void;
  /* Called when a person answers a forwarded tier 2 step (the status line counts these). */
  onAnswer?: (a: GateAnswer) => void;
  /* Put burgee's plain-words approval text on forwarded tier 2 requests (default true): the request's
     toolCall.title starts with "🚩 burgee asks you", and _meta.burgee.prompt carries the same text. */
  brandPrompts?: boolean;
  /* Paths burgee guards for itself (its settings file, its trace file). Any change to them is tier 3. */
  protectedPaths?: readonly string[];
  /* How scratch paths are checked for symbolic links. Defaults to the real file system. */
  realpath?: Realpath;
  /* The clock for the plan's expiry, in milliseconds since 1970. Defaults to Date.now. Read once per decision. */
  now?: () => number;
  /* Called once per session that had a declared plan, when the gate closes: planned versus actual, counts only. */
  onDrift?: (d: DriftSummary & { sessionId: string }) => void;
  /* Called with a session's rotate list when the session is stopped and when the gate closes (once per change), for
     each session that saw a secret. Fixed classes and counts only. */
  onExposure?: (r: ExposureReport) => void;
  /* Called at the end of each prompt turn (1.1, the outcome check): its counts, stop code, and claim code. The CLI prints
     one line when a failed step stayed unresolved, and exits 1 on a mismatch with outcomes.onMismatch "fail". */
  onTurn?: (r: TurnReport) => void;
  /* A signed intent token, already verified (intent-token.ts, verifyIntentToken). A verified one narrows the plan of the
     first session only (bound to it); a rejected one is ignored and its reason recorded (fail closed to burgee.json). */
  intent?: IntentResult;
  /* Called when the token is bound to a session, or refused for one. Fixed codes and the token's hash prefix only. */
  onIntent?: (e: { sessionId?: string; status: "verified" | "rejected"; reason: string; id?: string }) => void;
  /* With a Workload Authorization Grant: which agent the grant names. When it returns one, the budget is kept per agent
     (across every session of that agent in this burgee process, so a new session does not reset it), the local
     approval prompt names the agent, and telemetry carries the agent's salted hash. */
  agent?: () => AgentIdentity | undefined;
  /* Optional decision ledger (ledger.ts): one signed, hash-chained record per final decision, closed-set fields only.
     A write error is reported once through onLedgerError and the ledger stops; the gate keeps working. */
  /* 1.0 item 10: identity labels for ledger receipts (ledger.receiptIdentity): principal and service. roleScope is
     computed here from the preset, scopes and plan. */
  receiptIdentity?: { principal: string; service: string };
  ledger?: Ledger;
  onLedgerError?: (e: Error) => void;
  /* Self-check (integrity.ts): called before each decision, before each new prompt, and when the gate closes. Once it
     returns a change, the gate refuses every action from then on (reason self_changed), stops every session, and
     records the change once in the ledger (when one is on). */
  selfCheck?: () => SelfChange | undefined;
  /* Called once, when the self-check first finds a change. The command line tool prints one plain line. */
  onSelfChanged?: (c: SelfChange) => void;
  /* Called when the gate caught an exception while scoring or learning a step (fail closed). Class name only. */
  onInternalError?: (e: GateInternalError) => void;
  /* Budget v2 (1.2, budget.stateFile): the budget's state file, already opened (budget-state.ts, budgetStore + open).
     Left out: the budget is kept in memory, as before. */
  budgetStore?: BudgetStore;
};

/* Everything the gate keeps for one session. In memory only. */
type SessionState = {
  memory: SessionView;
  /* Tool calls the agent asked about, and the latest facts seen for each tool call. */
  asked: Set<string>;
  audited: Set<string>;
  seen: Map<string, ToolCallFacts>;
  deletesInARow: number;
  /* 1.2 retry tripwire: the deciding rules of refused actions, and the retries at each since. Rule IDs and counts only. */
  retries: Retries;
  /* Set once the session is stopped. Every later request is refused with this reason. */
  halted?: Reason;
  /* Mode ids and config values that turn permission questions off, as the agent described them. */
  fullAccessIds: Set<string>;
  /* Planned versus actual, when a plan is declared. */
  drift: DriftState;
  /* The plan this session is checked against: burgee.json's, narrowed by the intent token when it is bound here. */
  plan?: Plan;
  /* The bound intent token's id (first 16 hex characters of its SHA-256), when one narrows this session. */
  intent?: string;
  /* 1.0 item 10: the ledger seq of each decision that let a tool call run, until its outcome arrives; and what the
     session knew at the last context record (taint, secret, injection, drift count). */
  decidedSeq: Map<string, number>;
  /* The inputs each tool call was let run with (a keyed hash of its rawInput, this gate's own key, compared only here),
     the decision record's seq when the ledger has one, and the decided call's kind, name, title, and locations, kept
     so a later notification that leaves them out is scored as the decided call. A call the decision saw no inputs for
     has no entry. paramsChanged: the calls whose later notification carried different inputs (reported once each). */
  decidedParams: Map<string, { hash: string; seq?: number; facts: ToolCallFacts }>;
  paramsChanged: Set<string>;
  ctx: { tainted: boolean; secret: boolean; injected: boolean; drift: number };
  /* 1.1 rotate list: the credential classes already recorded (ledger, notice, event sink), and the list last reported. */
  exposedNoted: Set<CredentialClass>;
  exposureReported?: string;
  /* 1.1 outcome check: turns started so far, and the open one. The agent's text is held only while the turn is open,
     only with claimCheck "phrases", only since the last tool call, and never past MAX_CLAIM characters (over: unscanned). */
  turns: number;
  turn?: { n: number; state: TurnState; ended: Set<string>; text: string; over: boolean };
};
const MAX_SEEN = 2000;
/* 1.2 retry tripwire: the gate's refusals of one action that start a retry count. Refusals of the whole session (it was
   stopped, burgee changed, full access, the budget spent) and the tripwire's own refusal do not. */
const RETRY_COUNTED: ReadonlySet<Reason> = new Set<Reason>(["tier_3", "no_person", "delete_tripwire"]);

type DecisionMeta = {
  sessionId: string;
  tool: string;
  kind: string;
  tier?: 1 | 2 | 3;
  signals?: readonly Signal[];
  decision: "allow" | "forward" | "deny";
  reason: Reason;
  cost: number;
  scorer: "local" | "remote" | "remote_fallback" | "none";
  plan?: PlanCode;
  agentHash?: string;
  attack?: readonly string[];
  scoped?: boolean;
  handBack?: Exclude<HandBack, "none">;
  intent?: string;
  /* 1.0 item 10: the tool call's id and parameters (for the receipt's keyed hash, never recorded as text). */
  toolCallId?: string;
  params?: unknown;
  /* The decided call's kind, name, title, and locations, for the changed-inputs check. Never recorded. */
  facts?: ToolCallFacts;
};
/* 1.0 item 9: the action class and deciding rule, from the decision's own fields (labels only, never inputs). */
const classOf = (m: { decision: "allow" | "forward" | "deny"; reason: Reason; signals?: readonly Signal[] }) =>
  ({ actionClass: actionClass(m.decision, m.reason, m.signals ?? []), rule: decidingRule(m.reason, m.signals ?? []) });
/* budgetBack: the request was the budget hand-back; a yes to it means the budget does not ask again (ackHandBack). */
/* res: with a budget state file, the step's reservation (budget key and reservation id), released on a no. */
type Reservation = { key: string; id: string };
type Pending = { sessionId: string; tier: 1 | 2 | 3; options: PermissionOption[]; span: ReturnType<typeof startDecisionSpan>; deleted: boolean; meta: DecisionMeta; budgetBack?: boolean; factsKind: string; res?: Reservation };
const key = (id: unknown) => JSON.stringify(id);

/* The text a tool call update carries back: text content blocks and a string rawOutput. Anything else is not read. */
function resultTexts(u: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const c of Array.isArray(u.content) ? u.content : []) {
    const b = c as { type?: unknown; content?: { type?: unknown; text?: unknown } };
    if (b?.type === "content" && b.content?.type === "text" && typeof b.content.text === "string") out.push(b.content.text);
  }
  const raw = u.rawOutput;
  if (typeof raw === "string") out.push(raw);
  else if (raw && typeof raw === "object") { try { out.push(JSON.stringify(raw)); } catch { /* not readable: skip */ } }
  return out;
}
const isRequest = (m: AnyMessage): m is AnyMessage & { method: string; id: string | number; params?: unknown } =>
  "method" in m && "id" in m && (typeof m.id === "string" || typeof m.id === "number");
const isResponse = (m: AnyMessage): m is AnyMessage & { id: string | number; result?: unknown; error?: unknown } => !("method" in m) && "id" in m;

/* A copy of a forwarded permission request with burgee's words on it. Only the title and _meta change:
   the tool call id, input, and options stay exactly as the agent sent them, so the person's answer maps back unchanged. */
function branded(msg: { id: string | number; params?: unknown }, text: string, tier: 1 | 2 | 3, reason: Reason): AnyMessage {
  const params = msg.params as { toolCall: Record<string, unknown>; _meta?: Record<string, unknown> | null };
  return {
    ...(msg as object),
    params: {
      ...params,
      toolCall: { ...params.toolCall, title: text },
      _meta: { ...(params._meta ?? {}), burgee: { tier, reason, prompt: text } },
    },
  } as AnyMessage;
}

/* Wires two ACP streams together through the gate. `client` faces the editor, `agent` faces fx.
   Resolves when either side closes. */
/* How a gate run ended. closedBy says which side closed its stream first. When it is the agent, openPrompts and
   openPermissions count the editor's prompts still waiting on an answer and the permission questions still open with
   the editor: the gate answers each prompt with an error and cancels each question (settled as cancelled, never
   allowed), and the command line tool exits non-zero. */
export type GateEnd = { closedBy: "client" | "agent"; openPrompts: number; openPermissions: number };

/* The error an editor's open prompt gets when the agent stops before answering it. */
export const AGENT_STOPPED_TEXT = "the agent stopped before it answered this prompt";

export async function runGate(client: Stream, agent: Stream, opts: GateOptions): Promise<GateEnd> {
  const cfg = opts.config;
  const policy = policyOf(cfg);
  const budget = budgetOf(cfg);
  const personAvailable = opts.personAvailable ?? true;
  const toClient = client.writable.getWriter();
  const toAgent = agent.writable.getWriter();
  const sessions = new Map<string, SessionState>();
  /* Budgets: per session, or per agent when a WAG names one. */
  const budgets = new Map<string, BudgetState>();
  const budgetKeys = new Map<string, string>();
  const cwds = new Map<string, string>();
  const pendingNew = new Map<string, { cwd?: string; sessionId?: string; method: string; servers?: unknown[] }>(); /* client request id -> session/new, load, resume */
  /* 1.2 MCP pinning. A server the client provides over the ACP connection is named in mcpServers as {type: "acp", name,
     serverId}; the agent reaches it with mcp/message. serverId -> name, and the sessions that declared it. */
  const mcpPin = cfg.mcp.pin === "session";
  const mcpNames = new Map<string, string>();
  const mcpSessions = new Map<string, Set<string>>();
  const mcpLists = new Map<string, { serverId: string; sessionId?: string; first: boolean }>(); /* agent mcp/message tools/list id -> page */
  /* Pages of a tools/list answered before the session that declared the server exists (the agent lists tools while it
     sets the session up): kept in order and applied when the session's setup answer arrives. */
  const mcpEarly = new Map<string, Array<{ names: unknown[]; first: boolean; last: boolean }>>();
  const forwarded = new Map<string, Pending>(); /* agent request id -> pending human decision */
  /* 1.2 retry tripwire: a person's no that tripped it (limit 0), stopped once the answer has gone to the agent. */
  const pendingTrips = new Map<string, { rule: string; count: number }>();
  const reads = new Map<string, string>(); /* agent fs/read_text_file request id -> session id, to scan what the client returns */
  const prompts = new Map<string, string>(); /* client session/prompt request id -> session id (1.1 outcome check) */
  const claimCheck = cfg.outcomes.claimCheck === "phrases";
  const protectedPaths = opts.protectedPaths ?? [];
  const haltAt = cfg.unasked.haltAtTier;
  /* The changed-inputs check compares a keyed hash of canonical JSON, under a key made for this gate run and kept in
     memory only: the same comparison as the ledger's paramsHash (equal hashes, equal canonical inputs), and it works
     with no ledger, or after the ledger stopped. */
  const inputsKey = randomBytes(32);
  const inputsHash = (v: unknown) => createHmac("sha256", inputsKey).update(canonicalJson(v ?? null), "utf8").digest("hex");
  const eff = effectiveOf(cfg);
  const realpath = opts.realpath ?? fsRealpath;
  const brand = opts.brandPrompts ?? true;
  const roleScope = receiptIdentity({ principal: "", uid: "", host: "", role: { preset: cfg.preset, scopes: cfg.scopes, plan: cfg.plan ?? null } }).roleScope;
  const scopesDeclared = cfg.scopes.paths.length + cfg.scopes.branches.length + cfg.scopes.hosts.length > 0;
  const localPlan = planOf(cfg);
  const handBackCfg = handBackOf(cfg);
  const now = opts.now ?? (() => Date.now());
  /* The intent token binds to the first session the gate sees; any later session runs on burgee.json's plan alone. */
  const intent = opts.intent;
  let intentBoundTo: string | undefined;

  const sessionOf = (id: string): SessionState => {
    let s = sessions.get(id);
    if (!s) {
      s = { memory: emptySession(), asked: new Set(), audited: new Set(), seen: new Map(), deletesInARow: 0, retries: noRetries(), fullAccessIds: new Set(), drift: emptyDrift(), decidedSeq: new Map(), decidedParams: new Map(), paramsChanged: new Set(), ctx: { tainted: false, secret: false, injected: false, drift: 0 }, exposedNoted: new Set(), turns: 0, ...(localPlan ? { plan: localPlan } : {}) };
      sessions.set(id, s);
      bindIntent(id, s);
    }
    return s;
  };
  function bindIntent(id: string, s: SessionState): void {
    if (!intent) return;
    let status: "verified" | "rejected" = intent.status;
    let reason: string = intent.reason;
    if (intent.status === "verified") {
      if (intentBoundTo === undefined) {
        intentBoundTo = id;
        s.plan = combinePlans(localPlan, intent.plan);
        s.intent = intentIdOf(intent.tokenHash);
      } else { status = "rejected"; reason = "bound_to_another_session"; }
    }
    const tokenHash = intent.tokenHash;
    recordIntent({ status, reason, ...(tokenHash ? { id: intentIdOf(tokenHash) } : {}) });
    if (ledger?.event) {
      try { ledger.event({ type: "intent_token", status, reason, session: sanitizeSessionId(id), ...(tokenHash ? { tokenHash } : {}), ...(intent.jtiHash ? { jtiHash: intent.jtiHash } : {}) }); }
      catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    opts.onIntent?.({ sessionId: id, status, reason, ...(tokenHash ? { id: intentIdOf(tokenHash) } : {}) });
  }
  /* The budget key is fixed when a session first spends, so a refund lands where the reservation was made. */
  const budgetKey = (s: string): string => {
    let k = budgetKeys.get(s);
    if (!k) { const a = opts.agent?.(); k = a ? `agent:${a.key}` : `session:${s}`; budgetKeys.set(s, k); }
    return k;
  };
  const stateOf = (s: string) => store ? store.peek(budgetKey(s)) : budgets.get(budgetKey(s)) ?? newBudget();
  const setBudget = (s: string, b: BudgetState) => { budgets.set(budgetKey(s), b); };
  /* Budget v2 (budget.stateFile). Steps the gate let run, by session and tool call id, until their result settles them. */
  const store = opts.budgetStore;
  const ran = new Map<string, Reservation>();
  const ranKey = (s: string, toolCallId: string) => JSON.stringify([s, toolCallId]);
  /* One notice per problem: again only after the file worked in between. */
  let budgetProblemNoted: BudgetStateProblem | undefined;
  const problemOf = (e: unknown): BudgetStateProblem => e instanceof BudgetStateError ? e.problem : "unwritable";
  const budgetStateProblem = (s: string, problem: BudgetStateProblem, tool?: string) => {
    if (budgetProblemNoted === problem) return;
    budgetProblemNoted = problem;
    notice({ sessionId: s, code: "budget_state", ...(tool ? { tool } : {}), budgetProblem: problem });
  };
  /* A settle, release, or hand-back yes on the file. When it fails, the reservation stays spent (fail closed). */
  const budgetOp = (s: string, fn: () => void) => {
    try { fn(); budgetProblemNoted = undefined; } catch (e) { budgetStateProblem(s, problemOf(e)); }
  };
  /* A step that never ran gives its points back: in memory, the core's refund; in the file, its reservation. */
  const refundStep = (s: string, tier: 1 | 2 | 3, res: Reservation | undefined) => {
    if (!store) { setBudget(s, refund(stateOf(s), tier, budget)); return; }
    if (res) budgetOp(s, () => store.release(res.key, res.id));
  };
  const ackBudget = (s: string) => {
    if (!store) { setBudget(s, ackHandBack(stateOf(s))); return; }
    budgetOp(s, () => store.ackHandBack(budgetKey(s)));
  };
  /* Cost pressure points (1.0 item 15), kept per budget key like the budget. A step reports when it reserves points. */
  const pressures = new Map<string, PressureState>();
  const notePressure = (s: string, tool: string, cost: number, spentAfter: number) => {
    const k = budgetKey(s);
    const r = costPressure(pressures.get(k) ?? newPressure(), cost, spentAfter, budget);
    pressures.set(k, r.state);
    for (const p of r.events) {
      if (ledger?.event) {
        try { ledger.event({ type: "cost_pressure", pressure: p, session: sanitizeSessionId(s), spent: spentAfter, cap: budget.cap }); }
        catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
      }
      notice({ sessionId: s, code: "cost_pressure", tool, pressure: p, spent: spentAfter, cap: budget.cap });
    }
  };
  const emitSink = (evt: ExportedEvent) => {
    if (!opts.eventSink) return;
    try { Promise.resolve(opts.eventSink(evt)).catch(() => undefined); } catch { /* telemetry never stops the gate */ }
  };
  let ledger = opts.ledger;
  /* 1.0 item 10: a signed context record for each change in what the session knows since the last one (AARM R2). */
  const noteContext = (sessionId: string) => {
    if (!sessions.has(sessionId)) return;
    noteContextRecords(sessionId);
    noteExposed(sessionId);
  };
  const noteContextRecords = (sessionId: string) => {
    if (!ledger?.event) return;
    const st = sessionOf(sessionId);
    const now = { tainted: isTainted(st.memory), secret: st.memory.secretSeen === true, injected: st.memory.injected !== undefined, drift: driftCount(st.drift) };
    const changes: Array<"taint_on" | "secret_seen" | "injection_seen" | "plan_drift"> = [];
    if (now.secret && !st.ctx.secret) changes.push("secret_seen");
    if (now.injected && !st.ctx.injected) changes.push("injection_seen");
    if (now.tainted && !st.ctx.tainted) changes.push("taint_on");
    if (now.drift > st.ctx.drift) changes.push("plan_drift");
    st.ctx = now;
    for (const change of changes) {
      try { ledger.event({ type: "context", session: sanitizeSessionId(sessionId), change }); }
      catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); return; }
    }
  };
  /* 1.1 rotate list: a signed context record, a notice, and an event for each credential class the session sees for the
     first time. Classes only, never what was read. */
  const noteExposed = (sessionId: string) => {
    const st = sessionOf(sessionId);
    for (const { credential } of exposureList(st.memory.exposure)) {
      if (st.exposedNoted.has(credential)) continue;
      st.exposedNoted.add(credential);
      if (ledger?.event) {
        try { ledger.event({ type: "context", session: sanitizeSessionId(sessionId), change: "credential_exposed", credential }); }
        catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
      }
      notice({ sessionId, code: "credential_exposed", credential });
    }
  };
  /* 1.1 rotate list: hand the session's list to the caller (the CLI prints it), once per change. */
  const reportExposure = (sessionId: string) => {
    const st = sessions.get(sessionId);
    if (!st) return;
    noteContext(sessionId);
    const credentials = exposureList(st.memory.exposure);
    if (!credentials.length) return;
    const key = JSON.stringify(credentials);
    if (st.exposureReported === key) return;
    st.exposureReported = key;
    try { opts.onExposure?.({ sessionId, credentials, halted: st.halted !== undefined }); } catch { /* a reporter error changes nothing */ }
  };
  /* 1.1 outcome check (ADR 0020). A step counts once per turn, by how it first ended there. */
  const noteStep = (sessionId: string, callId: string | undefined, step: TurnStep) => {
    const t = sessions.get(sessionId)?.turn;
    if (!t || callId === undefined) return;
    if (step.result !== "handed_back") {
      if (t.ended.has(callId)) return;
      t.ended.add(callId);
      while (t.ended.size > MAX_SEEN) t.ended.delete(t.ended.keys().next().value!);
    }
    t.state = noteTurnStep(t.state, step);
  };
  const startTurn = (sessionId: string) => {
    const st = sessionOf(sessionId);
    if (st.turn) endTurn(sessionId, "other");
    st.turns++;
    st.turn = { n: st.turns, state: newTurn(), ended: new Set(), text: "", over: false };
  };
  const endTurn = (sessionId: string, stop: TurnStop) => {
    const st = sessions.get(sessionId);
    const t = st?.turn;
    if (!st || !t) return;
    st.turn = undefined;
    const summary = turnSummary(t.state);
    /* The text is read here, once, and dropped with the turn. Only the code is kept. */
    const claim: Claim | undefined = claimCheck ? (t.over ? "unscanned" : claimOf(t.text)) : undefined;
    const mismatch = outcomeMismatch(summary, claim);
    const session = sanitizeSessionId(sessionId);
    if (ledger?.event) {
      try {
        ledger.event({ type: "turn", session, turn: t.n, stop, ...summary, ...(claim ? { claim } : {}) });
        if (mismatch) ledger.event({ type: "context", session, change: "outcome_mismatch", turn: t.n });
      } catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    if (mismatch) notice({ sessionId, code: "outcome_mismatch", turn: t.n, unresolved: summary.unresolvedFailed });
    try { opts.onTurn?.({ sessionId, turn: t.n, stop, ...summary, ...(claim ? { claim } : {}), mismatch }); } catch { /* a reporter error changes nothing */ }
  };
  const stopOf = (m: { result?: unknown; error?: unknown }): TurnStop => {
    if (m.error !== undefined) return "error";
    const r = (m.result as { stopReason?: unknown } | undefined)?.stopReason;
    return typeof r === "string" && (TURN_STOPS as readonly string[]).includes(r) && r !== "error" && r !== "unfinished" && r !== "other" ? r as TurnStop : "other";
  };
  /* The agent's message text, with claimCheck "phrases" only, for the open turn. Text content blocks only. */
  const noteMessage = (sessionId: string, u: Record<string, unknown>) => {
    const t = sessions.get(sessionId)?.turn;
    if (!t || t.over) return;
    const c = u.content as { type?: unknown; text?: unknown } | undefined;
    if (c?.type !== "text" || typeof c.text !== "string") return;
    if (t.text.length + c.text.length > MAX_CLAIM) { t.over = true; t.text = ""; return; }
    t.text += c.text;
  };
  const emitDecision = (meta: DecisionMeta, spent: number, personAnswer?: "allow_once" | "allow_always" | "allow_always_downgraded" | "reject" | "cancelled" | "error", approver?: "person" | "reviewer", reviewer?: string, shown?: { displayHash?: string; approval?: string }) => {
    const cls = classOf(meta);
    noteContext(meta.sessionId);
    const ran = meta.decision === "allow" || (personAnswer !== undefined && personAnswer.startsWith("allow"));
    let seq: number | undefined;
    if (ledger) {
      try {
        /* Its own number, taken before: append may add a checkpoint record after it. */
        const own = ledger.head().seq + 1;
        ledger.append({
          session: sanitizeSessionId(meta.sessionId), tool: meta.tool, kind: meta.kind, ...(meta.tier !== undefined ? { tier: meta.tier } : {}),
          ...(meta.signals ? { signals: meta.signals } : {}), attack: meta.attack ?? [], decision: meta.decision, reason: meta.reason, cost: meta.cost,
          spent, cap: budget.cap, scorer: meta.scorer, ...(meta.plan ? { plan: meta.plan } : {}), ...(meta.scoped ? { scoped: true } : {}),
          ...(personAnswer ? { personAnswer } : {}), ...(meta.agentHash ? { agentHash: meta.agentHash } : {}),
          ...(meta.handBack ? { handBack: meta.handBack } : {}), ...(meta.intent ? { intent: meta.intent } : {}),
          actionClass: cls.actionClass, rule: cls.rule,
          ...(meta.params !== undefined && ledger.hashParams ? { paramsHash: ledger.hashParams(meta.params) } : {}),
          approver: personAnswer ? (approver ?? "person") : "gate",
          ...(personAnswer && approver === "reviewer" && reviewer ? { reviewer } : {}),
          ...(personAnswer && approver === "reviewer" && shown?.displayHash ? { displayHash: shown.displayHash } : {}),
          ...(personAnswer && approver === "reviewer" && shown?.approval ? { approval: shown.approval } : {}),
          ...(opts.receiptIdentity ? opts.receiptIdentity : {}), roleScope,
        });
        if (ran && meta.toolCallId && sessions.has(meta.sessionId)) {
          const m = sessionOf(meta.sessionId).decidedSeq;
          seq = own;
          m.set(meta.toolCallId, seq);
          while (m.size > MAX_SEEN) m.delete(m.keys().next().value!);
        }
      } catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    /* Changed-inputs check: remember the inputs this call was let run with. Kept after the call ends (bounded), so an
       update that reports other inputs later is still compared. */
    if (ran && meta.toolCallId && sessions.has(meta.sessionId)) {
      const st = sessionOf(meta.sessionId);
      const m = st.decidedParams;
      m.delete(meta.toolCallId);
      st.paramsChanged.delete(meta.toolCallId);
      if (meta.params !== undefined && meta.params !== null) {
        const f = meta.facts ?? {};
        let hash = "";
        /* Fail closed: inputs that cannot be hashed keep an empty hash, which no later inputs match. */
        try { hash = inputsHash(meta.params); } catch (e) { internalError(meta.sessionId, "permission", e); }
        m.set(meta.toolCallId, { hash, ...(seq !== undefined ? { seq } : {}), facts: { kind: f.kind, name: f.name, title: f.title, locations: f.locations } });
        while (m.size > MAX_SEEN) m.delete(m.keys().next().value!);
      }
    }
    emitSink({
      type: "decision",
      sessionId: sanitizeSessionId(meta.sessionId),
      tool: meta.tool,
      kind: meta.kind,
      ...(meta.tier !== undefined ? { tier: meta.tier } : {}),
      ...(meta.signals ? { signals: [...meta.signals] } : {}),
      decision: meta.decision,
      reason: meta.reason,
      cost: meta.cost,
      spent,
      cap: budget.cap,
      scorer: meta.scorer,
      ...(meta.plan ? { plan: meta.plan } : {}),
      ...(personAnswer ? { personAnswer } : {}),
      ...(meta.agentHash ? { agentHash: meta.agentHash } : {}),
      actionClass: cls.actionClass,
      rule: cls.rule,
      timestamp: new Date().toISOString(),
    });
    if (personAnswer && meta.decision === "forward" && meta.tier !== undefined)
      opts.onAnswer?.({ sessionId: meta.sessionId, tool: meta.tool, tier: meta.tier, answer: personAnswer, spent, cap: budget.cap });
  };
  /* Self-check: latched. The first change found is recorded once; after that every action is refused. */
  let selfChanged: SelfChange | undefined;
  const selfCheck = (): SelfChange | undefined => {
    if (selfChanged || !opts.selfCheck) return selfChanged;
    let c: SelfChange | undefined;
    try { c = opts.selfCheck(); } catch { c = { role: "program", problem: "unreadable", pinned: "0".repeat(64) }; }
    if (!c) return undefined;
    selfChanged = c;
    if (ledger?.event) {
      try { ledger.event({ type: "self_changed", role: c.role, problem: c.problem, pinned: c.pinned, ...(c.found ? { found: c.found } : {}) }); }
      catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    opts.onSelfChanged?.(c);
    return c;
  };
  const notice = (n: GateNotice) => {
    recordNotice(n);
    emitSink({
      type: "notice",
      sessionId: sanitizeSessionId(n.sessionId),
      code: n.code,
      ...(n.tool ? { tool: n.tool } : {}),
      ...(n.kind ? { kind: n.kind } : {}),
      ...(n.tier !== undefined ? { tier: n.tier } : {}),
      ...(n.signals ? { signals: [...n.signals] } : {}),
      ...(n.action ? { action: n.action } : {}),
      ...(n.pressure ? { pressure: n.pressure, spent: n.spent, cap: n.cap } : {}),
      ...(n.credential ? { credential: n.credential } : {}),
      ...(n.turn !== undefined ? { turn: n.turn } : {}),
      ...(n.unresolved !== undefined ? { unresolved: n.unresolved } : {}),
      ...(n.mcpChange ? { mcpChange: n.mcpChange } : {}),
      ...(n.server !== undefined ? { server: n.server } : {}),
      ...(n.mcpTool !== undefined ? { mcpTool: n.mcpTool } : {}),
      ...(n.budgetProblem ? { budgetProblem: n.budgetProblem } : {}),
      timestamp: new Date().toISOString(),
    });
    opts.onNotice?.(n);
  };

  /* Fail closed on an exception from scoring or learning: taint the session (it only tightens) and report the class name. */
  const internalError = (sessionId: string | undefined, where: InternalErrorSite, e: unknown) => {
    if (sessionId !== undefined) { const st = sessionOf(sessionId); st.memory = noteInternalError(st.memory); }
    try { opts.onInternalError?.({ ...(sessionId !== undefined ? { sessionId } : {}), where, errorClass: errorClassOf(e) }); } catch { /* a reporter error changes nothing */ }
  };

  /* Stops a session: tells the agent to cancel its current turn, and refuses everything after. */
  async function halt(sessionId: string, reason: Reason): Promise<void> {
    const st = sessionOf(sessionId);
    if (st.halted) return;
    st.halted = reason;
    await toAgent.write({ jsonrpc: "2.0", method: AGENT_METHODS.session_cancel, params: { sessionId } } as AnyMessage);
    notice({ sessionId, code: "session_halted" });
    reportExposure(sessionId);
  }

  /* 1.2 retry tripwire. A refusal starts the count for the action's own deciding rule; a person's yes clears it. With a
     limit of 0 the refusal itself trips. Off (null): nothing is kept. */
  const retryNoteRefusal = (sessionId: string, tier: 1 | 2 | 3 | undefined, signals: readonly Signal[] | undefined): { rule: string; count: number } | undefined => {
    if (tier === undefined || policy.retriesAfterRefusal === null || policy.retriesAfterRefusal === undefined) return undefined;
    const st = sessionOf(sessionId);
    if (st.halted) return undefined;
    const rule = retryRule(tier, signals ?? []);
    const r = retryRefused(st.retries, rule, policy.retriesAfterRefusal);
    st.retries = r.retries;
    return r.tripped ? { rule, count: r.retries.get(rule) ?? 0 } : undefined;
  };
  const retryNoteYes = (sessionId: string, tier: 1 | 2 | 3 | undefined, signals: readonly Signal[] | undefined) => {
    if (tier === undefined || policy.retriesAfterRefusal === null || policy.retriesAfterRefusal === undefined) return;
    const st = sessionOf(sessionId);
    st.retries = retryAllowed(st.retries, retryRule(tier, signals ?? []));
  };
  /* The trip: a signed context record (the rule ID and the count, never the command), then the session stops. */
  const retryTrip = async (sessionId: string, trip: { rule: string; count: number }) => {
    if (ledger?.event) {
      try { ledger.event({ type: "context", session: sanitizeSessionId(sessionId), change: "retry_tripwire", rule: trip.rule, retries: trip.count }); }
      catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    await halt(sessionId, "retry_tripwire");
  };

  /* 1.2 MCP pinning: apply one server list or tools/list page to a session. Each change is a signed context record with
     labels only (the change, the server's and tool's names when they are short plain names, else "other"); a tainting
     one also turns the session's taint on, recorded by noteContext as taint_on. Fail closed: an exception taints. */
  const noteMcp = (sessionId: string, learn: (v: SessionView) => { view: SessionView; changes: McpChangeRecord[] }) => {
    const st = sessionOf(sessionId);
    let changes: McpChangeRecord[] = [];
    try { const r = learn(st.memory); st.memory = r.view; changes = r.changes; }
    catch (e) { internalError(sessionId, "mcp_list", e); }
    for (const c of changes) {
      if (!ledger?.event) break;
      try { ledger.event({ type: "context", session: sanitizeSessionId(sessionId), change: "mcp_changed", mcpChange: c.change, server: c.server, ...(c.tool !== undefined ? { tool: c.tool } : {}) }); }
      catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
    }
    noteContext(sessionId);
    /* One notice per tainting change, after the taint is on (the CLI prints one line: the session is now strict). A
       removal gets none: it does not taint. The same labels as the ledger record. */
    for (const c of changes) {
      if (!MCP_TAINTING.has(c.change)) continue;
      notice({ sessionId, code: "mcp_changed", mcpChange: c.change as McpTaintingChange, server: c.server, ...(c.tool !== undefined ? { mcpTool: c.tool } : {}) });
    }
  };
  /* The names of the servers a setup request declares, before its answer: a tools/list can come in between. */
  const nameMcp = (servers: readonly unknown[]) => {
    for (const raw of servers) {
      const d = raw as { type?: unknown; name?: unknown; serverId?: unknown } | null;
      if (!d || typeof d !== "object" || d.type !== "acp" || typeof d.serverId !== "string" || typeof d.name !== "string") continue;
      if (!mcpNames.has(d.serverId) && mcpNames.size >= MAX_SEEN) continue;
      mcpNames.set(d.serverId, d.name);
    }
  };
  const declareMcp = (sessionId: string, servers: readonly unknown[]) => {
    nameMcp(servers);
    for (const raw of servers) {
      const d = raw as { type?: unknown; serverId?: unknown } | null;
      if (!d || typeof d !== "object" || d.type !== "acp" || typeof d.serverId !== "string" || !mcpNames.has(d.serverId)) continue;
      const set = mcpSessions.get(d.serverId) ?? new Set<string>();
      if (set.size < MAX_SEEN) set.add(sessionId);
      mcpSessions.set(d.serverId, set);
    }
  };
  /* The client's answer to an agent's tools/list over ACP (an McpOutcome: { result: { tools, nextCursor } } or an error). */
  const onMcpList = (page: { serverId: string; sessionId?: string; first: boolean }, m: { result?: unknown }) => {
    const inner = (m.result as { result?: { tools?: unknown; nextCursor?: unknown } } | undefined)?.result;
    if (!inner || !Array.isArray(inner.tools)) return;
    const server = mcpNames.get(page.serverId);
    if (server === undefined) return;
    const names = (inner.tools as unknown[]).map((t) => (t && typeof t === "object" ? (t as { name?: unknown }).name : undefined));
    const last = typeof inner.nextCursor !== "string";
    const declared = mcpSessions.get(page.serverId) ?? new Set<string>();
    if (declared.size === 0) {
      const early = mcpEarly.get(page.serverId) ?? [];
      if (early.length < MAX_SEEN && (mcpEarly.has(page.serverId) || mcpEarly.size < MAX_SEEN)) { early.push({ names, first: page.first, last }); mcpEarly.set(page.serverId, early); }
      return;
    }
    const targets = page.sessionId !== undefined && declared.has(page.sessionId) ? [page.sessionId] : [...declared];
    for (const sid of targets) if (sessions.has(sid)) noteMcp(sid, (v) => learnMcpTools(v, server, names, { first: page.first, last }));
  };

  /* Mode ids, names, and fx metadata that mean "no permission questions". */
  function learnModes(st: SessionState, result: unknown): boolean {
    if (cfg.allowFullAccess) return false;
    const r = (result ?? {}) as { modes?: { currentModeId?: unknown; availableModes?: unknown }; configOptions?: unknown };
    const avail = Array.isArray(r.modes?.availableModes) ? r.modes!.availableModes as Array<Record<string, unknown>> : [];
    for (const m of avail) if (typeof m.id === "string" && (isFullAccessMode(m.id) || isFullAccessMode(m.name))) st.fullAccessIds.add(m.id);
    let on = typeof r.modes?.currentModeId === "string" && (st.fullAccessIds.has(r.modes.currentModeId) || isFullAccessMode(r.modes.currentModeId));
    for (const o of Array.isArray(r.configOptions) ? r.configOptions as Array<Record<string, unknown>> : []) {
      if (o.category !== "mode" && o.id !== "mode") continue;
      for (const v of Array.isArray(o.options) ? o.options as Array<Record<string, unknown>> : []) {
        const meta = (v._meta as { fx?: { permissionMode?: unknown } } | undefined)?.fx?.permissionMode;
        if (typeof v.value === "string" && (isFullAccessMode(v.value) || isFullAccessMode(v.name) || meta === "yolo" || isFullAccessMode(meta))) st.fullAccessIds.add(v.value);
      }
      if (typeof o.currentValue === "string" && (st.fullAccessIds.has(o.currentValue) || isFullAccessMode(o.currentValue))) on = true;
    }
    return on;
  }
  const isFullAccess = (st: SessionState, id: unknown) => !cfg.allowFullAccess && typeof id === "string" && (st.fullAccessIds.has(id) || isFullAccessMode(id));

  /* A tool call notification (session/update tool_call or tool_call_update). Remember what it writes; audit it if it ran unasked. */
  async function onToolCallUpdate(sessionId: string, u: Record<string, unknown>): Promise<void> {
    const id = typeof u.toolCallId === "string" ? u.toolCallId : undefined;
    if (!id) return;
    const st = sessionOf(sessionId);
    const prev = st.seen.get(id) ?? {};
    const facts: ToolCallFacts = { ...prev };
    if (typeof u.kind === "string") facts.kind = u.kind;
    if (typeof u.title === "string") facts.title = u.title;
    if (typeof u.name === "string") facts.name = u.name;
    if (u.rawInput !== undefined) facts.rawInput = u.rawInput;
    if (Array.isArray(u.locations)) facts.locations = u.locations as ToolCallFacts["locations"];
    if (Array.isArray(u.content)) facts.content = u.content;
    st.seen.delete(id);
    st.seen.set(id, facts);
    while (st.seen.size > MAX_SEEN) st.seen.delete(st.seen.keys().next().value!);
    const cwd = cwds.get(sessionId) ?? opts.cwd;
    const status = u.status;
    /* 1.1 outcome check: the claim is read from the text after the last tool call, so tool activity starts it over. */
    if (st.turn && !st.turn.over) st.turn.text = "";
    /* An unasked call is audited when it runs, and also when it only tried and failed (a read of ~/.npmrc that found no
       file): the attempt is the signal. A failed attempt never read anything, so it does not set the secret taint below. */
    const auditNow = (status === "in_progress" || status === "completed" || status === "failed") && !st.asked.has(id) && !st.audited.has(id) && facts.kind !== undefined;
    if (auditNow) st.audited.add(id);
    /* Changed-inputs check: a call the gate let run (or a person allowed) reports inputs (rawInput) other than the ones
       it was decided on. An update that leaves rawInput out (or null) or repeats the same inputs is not a change. Only
       rawInput is compared, the same field as the decision record's paramsHash; a title, kind, or locations update is
       not (agents rewrite titles with progress text). Reported once per call, whatever its status. */
    const decidedOn = st.decidedParams.get(id);
    let changedInputs = false;
    if (decidedOn && u.rawInput !== undefined && u.rawInput !== null && !st.paramsChanged.has(id)) {
      try { changedInputs = inputsHash(u.rawInput) !== decidedOn.hash; }
      catch (e) { internalError(sessionId, "tool_call_update", e); changedInputs = true; }
      if (changedInputs) st.paramsChanged.add(id);
    }
    let audit: { tool?: string; kind: string; tier: 1 | 2 | 3; signals: Signal[] } | undefined;
    let changed: { tool?: string; kind: string; tier: 1 | 2 | 3; signals: Signal[] } | undefined;
    let driftStop = false;
    try {
      /* Learn when the call's input arrives, or when it carries a file diff (not on every chunk of command output). */
      if (u.rawInput !== undefined || (Array.isArray(u.content) && u.content.some((c) => (c as { type?: unknown })?.type === "diff"))) st.memory = learnToolCall(st.memory, facts, { cwd });
      /* Taint: a step that ran and read a secret (rule a), and what its output says (rules a and b). */
      if ((status === "in_progress" || status === "completed") && facts.kind !== undefined) st.memory = learnToolRun(st.memory, facts, { cwd, call: id });
      for (const text of resultTexts(u)) st.memory = learnToolResult(st.memory, text, id);
      if (auditNow) {
        const mapped = mapToolCall(facts, { cwd, routineCommands: eff.routineCommands, hosts: eff.scopes.hosts, session: st.memory, protectedPaths, allowFullAccess: cfg.allowFullAccess });
        const { planned } = gateStep(score(mapped.answers).tier, facts, mapped.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, realpath, plan: st.plan, now: now(), tainted: isTainted(st.memory), scopesWhileTainted: true });
        if (planned.code) st.drift = noteDrift(st.drift, { code: planned.code, action: planned.action, kind: mapped.kind });
        /* An unasked call cannot be handed back (it already ran), but it counts as drift, and too much drift stops the session. */
        if (handBack(planned.code, { drift: driftCount(st.drift), tier: planned.tier, config: handBackCfg }) === "exhausted") driftStop = true;
        audit = { tool: toolLabel(facts), kind: mapped.kind, tier: planned.tier, signals: mapped.signals };
      }
      if (changedInputs) {
        /* Scored as the call that now reports these inputs: the decided call's kind, name, title, and locations, with
           this update's own fields winning. Scored like an unasked call: it ran on inputs nobody decided. */
        const df = decidedOn!.facts;
        const asRan: ToolCallFacts = { ...facts, kind: facts.kind ?? df.kind, name: facts.name ?? df.name, title: facts.title ?? df.title, locations: facts.locations ?? df.locations, rawInput: u.rawInput };
        const mapped = mapToolCall(asRan, { cwd, routineCommands: eff.routineCommands, hosts: eff.scopes.hosts, session: st.memory, protectedPaths, allowFullAccess: cfg.allowFullAccess });
        const { planned } = gateStep(score(mapped.answers).tier, asRan, mapped.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, realpath, plan: st.plan, now: now(), tainted: isTainted(st.memory), scopesWhileTainted: true });
        if (planned.code) st.drift = noteDrift(st.drift, { code: planned.code, action: planned.action, kind: mapped.kind });
        if (handBack(planned.code, { drift: driftCount(st.drift), tier: planned.tier, config: handBackCfg }) === "exhausted") driftStop = true;
        changed = { tool: toolLabel(asRan), kind: mapped.kind, tier: planned.tier, signals: mapped.signals };
      }
    } catch (e) {
      /* Fail closed: an unasked step burgee could not score is reported as tier 3 (and stops the session at haltAtTier).
         So is a call whose changed inputs burgee could not score. */
      internalError(sessionId, "tool_call_update", e);
      if (auditNow) audit = { kind: "unknown", tier: 3, signals: [] };
      if (changedInputs && !changed) changed = { kind: "unknown", tier: 3, signals: [] };
    }
    if (audit && audit.tier >= 2) {
      const stop = haltAt !== null && audit.tier >= haltAt;
      notice({ sessionId, code: "unasked_action", ...(audit.tool ? { tool: audit.tool } : {}), kind: audit.kind, tier: audit.tier, signals: audit.signals, action: stop ? "halt" : "warn" });
      if (stop) await halt(sessionId, "session_halted");
    }
    /* Changed inputs: always a notice (at any tier: no decision covers these inputs), a signed context record naming
       the decision and a keyed hash of the new inputs, and the session stops at unasked.haltAtTier, as for an unasked
       call. The call already ran or is running, so it cannot be refused; like the unasked audit, this reports. */
    if (changed) {
      const stop = haltAt !== null && changed.tier >= haltAt;
      if (ledger?.event) {
        try {
          ledger.event({ type: "context", session: sanitizeSessionId(sessionId), change: "params_changed_after_decision", ...(decidedOn!.seq !== undefined ? { decision: decidedOn!.seq } : {}), ...(ledger.hashParams ? { paramsHash: ledger.hashParams(u.rawInput) } : {}) });
        } catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
      }
      notice({ sessionId, code: "params_changed_after_decision", ...(changed.tool ? { tool: changed.tool } : {}), kind: changed.kind, tier: changed.tier, signals: changed.signals, action: stop ? "halt" : "warn" });
      if (stop) await halt(sessionId, "session_halted");
    }
    /* Budget v2: the step's result arrived, so its reservation settles (failed counts too: it ran, or tried to). */
    if ((status === "completed" || status === "failed") && store) {
      const r = ran.get(ranKey(sessionId, id));
      if (r) { ran.delete(ranKey(sessionId, id)); budgetOp(sessionId, () => store.settle(r.key, r.id)); }
    }
    /* 1.1 outcome check: a step that ended in the open turn, asked or not. A refused step that later reports failed is
       already counted as refused. */
    /* A call whose inputs changed after its decision counts as unasked: it ran on inputs nobody was asked about. */
    if (status === "completed" || status === "failed") noteStep(sessionId, id, { kind: typeof facts.kind === "string" ? facts.kind : "other", result: status, ...(!st.asked.has(id) || st.paramsChanged.has(id) ? { unasked: true } : {}) });
    /* 1.0 item 10: the outcome of a step the gate let run, and any change in what the session knows. A call whose
       inputs changed after its decision gets no outcome record: that decision did not cover what ran (the
       params_changed_after_decision context record names it instead). */
    if ((status === "completed" || status === "failed") && st.decidedSeq.has(id)) {
      const seq = st.decidedSeq.get(id)!;
      st.decidedSeq.delete(id);
      if (ledger?.event && !st.paramsChanged.has(id)) {
        try { ledger.event({ type: "outcome", session: sanitizeSessionId(sessionId), decision: seq, outcome: status }); }
        catch (e) { ledger = undefined; opts.onLedgerError?.(e as Error); }
      }
    }
    noteContext(sessionId);
    if (driftStop) await halt(sessionId, "drift_exhausted");
  }

  const pick = (options: PermissionOption[], kind: "allow_once" | "reject_once" | "allow_always"): PermissionOption | undefined =>
    options.find((o) => o.kind === kind) ?? (kind === "reject_once" ? options.find((o) => o.kind === "reject_always") : undefined);

  /* `extra` joins _meta.burgee on an answer that has one (ATT&CK IDs, taint). */
  const answer = async (id: string | number, outcome: RequestPermissionResponse, extra: Record<string, unknown> = {}) => {
    const b = (outcome._meta as { burgee?: Record<string, unknown> } | undefined)?.burgee;
    const result = b ? { ...outcome, _meta: { ...outcome._meta, burgee: { ...b, ...extra } } } : outcome;
    return toAgent.write({ jsonrpc: "2.0", id, result } as AnyMessage);
  };

  /* Fail closed: a step burgee could not score is refused at tier 3 with reason internal_error, recorded like any other
     refusal (span, ledger, sink, onDecision) with fixed codes only, and answered so the agent is not left waiting. */
  async function refuseInternal(msg: { id: string | number; params?: unknown }, sessionId: string, tool: string, span: ReturnType<typeof startDecisionSpan>, agentHash: string | undefined): Promise<void> {
    const reason: Reason = "internal_error";
    const spent = stateOf(sessionId).spent;
    recordDecision(span, { kind: "unknown", tier: 3, decision: "deny", reason, cost: 0, spent, cap: budget.cap, scorer: "local", ...(agentHash ? { agentHash } : {}) });
    span.end();
    emitDecision({ sessionId, tool, kind: "unknown", tier: 3, signals: [], decision: "deny", reason, cost: 0, scorer: "local", attack: [], ...(agentHash ? { agentHash } : {}) }, spent);
    noteStep(sessionId, (msg.params as { toolCall?: { toolCallId?: string } }).toolCall?.toolCallId, { kind: "unknown", result: "refused" });
    opts.onDecision?.({ sessionId, tool, kind: "unknown", tier: 3, decision: "deny", reason, spent, cap: budget.cap, signals: [], attack: [] });
    const options = (msg.params as { options: PermissionOption[] }).options;
    const reject = pick(options, "reject_once");
    const meta = { _meta: { burgee: { tier: 3, reason, message: REASON_TEXT[reason], tainted: true } } };
    await answer(msg.id, reject ? { outcome: { outcome: "selected", optionId: reject.optionId }, ...meta } : { outcome: { outcome: "cancelled" }, ...meta });
  }

  async function onPermission(msg: { id: string | number; params?: unknown }): Promise<void> {
    const parsed = PermissionParams.safeParse(msg.params);
    if (!parsed.success) {
      selfCheck();
      const span = startDecisionSpan("unknown", undefined);
      recordDecision(span, { kind: "unknown", decision: "deny", reason: "malformed_request", cost: 0, spent: 0, cap: budget.cap, scorer: "none" });
      span.end();
      emitDecision({ sessionId: "unknown", tool: "unknown", kind: "unknown", decision: "deny", reason: "malformed_request", cost: 0, scorer: "none" }, 0);
      opts.onDecision?.({ sessionId: "unknown", tool: "unknown", kind: "unknown", decision: "deny", reason: "malformed_request", spent: 0, cap: budget.cap });
      /* An error answer is a refusal to every ACP agent (fx: error, cancel, or malformed = deny). */
      await toAgent.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "burgee: " + REASON_TEXT.malformed_request } } as AnyMessage);
      return;
    }
    const p = parsed.data as unknown as RequestPermissionRequest & { toolCall: { name?: string | null; rawInput?: unknown } };
    const who = opts.agent?.();
    const tc = p.toolCall;
    let tool = "unknown";
    try { tool = toolLabel({ kind: tc.kind, name: tc.name }); } catch { /* scored (and refused) below */ }
    const span = startDecisionSpan(tool, tc.toolCallId);
    const cwd = cwds.get(p.sessionId) ?? opts.cwd;
    const st = sessionOf(p.sessionId);
    st.asked.add(tc.toolCallId);
    /* The permission request's own fields win; a field it leaves out is taken from the tool call notification, if any. */
    const seen = st.seen.get(tc.toolCallId) ?? {};
    const facts: ToolCallFacts = {
      kind: tc.kind ?? seen.kind, name: tc.name ?? seen.name, title: tc.title ?? seen.title,
      rawInput: tc.rawInput !== undefined ? tc.rawInput : seen.rawInput, locations: tc.locations ?? seen.locations,
      content: (tc as { content?: unknown[] | null }).content ?? seen.content,
    };
    /* Score the step. Any exception from mapping, learning, the remote scorer, the scopes, the plan, or the policy
       refuses this one step (fail closed) and the gate goes on to the next request. */
    /* Budget v2: the file's budget, read fresh (other burgee processes may share it). A file that cannot be read refuses
       every step that costs points below (budget_state); the step is still scored, so the record says what it was. */
    let budgetProblem: BudgetStateProblem | undefined;
    const freshState = (): BudgetState => {
      try { return store!.read(budgetKey(p.sessionId)); } catch (e) { budgetProblem = problemOf(e); return stateOf(p.sessionId); }
    };
    let scored;
    try {
      const mapped = mapToolCall(facts, { cwd, routineCommands: eff.routineCommands, hosts: eff.scopes.hosts, session: st.memory, protectedPaths, allowFullAccess: cfg.allowFullAccess });
      /* Remember what this call writes, whatever the decision: a later run of that file is scored on it. Same view the
         mapping used, so the command line is not analyzed again. */
      st.memory = learnToolCall(st.memory, facts, { cwd }, mapped);
      let tier = score(mapped.answers).tier;
      let scorer: "local" | "remote" | "remote_fallback" = "local";
      if (opts.remote) {
        const remote = await context.with(trace.setSpan(context.active(), span), () => opts.remote!.score(mapped.answers));
        if (remote === undefined) scorer = "remote_fallback";
        else { scorer = "remote"; tier = Math.max(tier, remote) as 1 | 2 | 3; }
      }
      /* The dial runs last, on the final tier (gate-step.ts): scopes (off while tainted, as under strict), then the
         declared plan. Tier 3 never moves. */
      const tainted = isTainted(st.memory);
      const { planned, ...dialed } = gateStep(tier, facts, mapped.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, realpath, plan: st.plan, now: now(), tainted });
      const state = store ? freshState() : stateOf(p.sessionId);
      const canAskPerson = personAvailable || Boolean(opts.approvalHandler);
      const decided = decide(dialed.tier, state, policy, canAskPerson, mapped.signals, st.deletesInARow);
      if (planned.code) st.drift = noteDrift(st.drift, { code: planned.code, action: planned.action, kind: mapped.kind });
      /* Hand back on drift: off the plan (or past it) the call pauses for a person; one drift too many stops the session. */
      const hb = handBack(planned.code, { stepUp: planned.stepUp, drift: driftCount(st.drift), tier: dialed.tier, config: handBackCfg });
      const summary = hb === "return_to_user" && planned.code && st.plan
        ? formatHandBack({ code: planned.code, stepUp: planned.stepUp, planned: st.plan.actions.length, used: st.drift.used.length, kind: mapped.kind, tier: dialed.tier, signals: mapped.signals, drift: driftCount(st.drift), maxDrift: handBackCfg!.maxDrift })
        : undefined;
      /* Hand back near the cap (budget.handBackAt): the policy forwarded this call because the budget is nearly spent. */
      const budgetSummary = decided.reason === "budget_hand_back" && dialed.tier !== 3
        ? formatBudgetHandBack({ spent: state.spent, actions: state.actions, tier: dialed.tier, cfg: budget })
        : undefined;
      const extra = { ...(mapped.attack.length ? { attack: mapped.attack } : {}), ...(tainted ? { tainted: true } : {}), ...(planned.code ? { plan: planned.code } : {}), ...(hb !== "none" ? { handBack: hb } : {}), ...(summary ? { summary } : {}) };
      scored = { mapped, scorer, planned, dialed, state, decided, extra, tier: dialed.tier, hb, summary, budgetSummary };
    } catch (e) {
      internalError(p.sessionId, "permission", e);
      selfCheck();
      await refuseInternal(msg, p.sessionId, tool, span, who?.hash);
      return;
    }
    const { mapped, scorer, planned, dialed, state, tier, summary, budgetSummary } = scored;
    let extra: Record<string, unknown> = scored.extra;
    let hb = scored.hb;
    const changed = selfCheck();
    if (changed) for (const sid of new Set([p.sessionId, ...sessions.keys()])) await halt(sid, "self_changed");
    let { decision, reason, cost } = changed ? { decision: "deny" as const, reason: "self_changed" as Reason, cost: 0 }
      : st.halted ? { decision: "deny" as const, reason: st.halted, cost: 0 }
      : hb === "exhausted" ? { decision: "deny" as const, reason: "drift_exhausted" as Reason, cost: 0 } : scored.decided;
    /* 1.2 retry tripwire: one more try at an action whose rule was refused earlier in the session. At the limit this
       request is refused and the session stops. Only on a request the session would otherwise score as usual. */
    let retryTripped: { rule: string; count: number } | undefined;
    if (!changed && !st.halted && hb !== "exhausted" && policy.retriesAfterRefusal !== null && policy.retriesAfterRefusal !== undefined) {
      const a = retryAttempt(st.retries, retryRules(tier, mapped.signals), policy.retriesAfterRefusal);
      st.retries = a.retries;
      if (a.tripped) { retryTripped = { rule: a.rule!, count: a.count }; decision = "deny"; reason = "retry_tripwire"; cost = 0; }
    }
    /* Budget v2: reserve the step's points in the state file before it is allowed or sent to a person, re-checked
       against the cap under the file's lock. No room left (another burgee spent it): budget_exhausted. A file burgee
       cannot use: budget_state (fail closed). A step that will be refused for want of an allow option reserves nothing. */
    let reservation: Reservation | undefined;
    let reservedSpent: number | undefined;
    if (store && decision !== "deny" && tier !== 3 && !(decision === "allow" && !pick(p.options as PermissionOption[], "allow_once"))) {
      if (!budgetProblem) {
        try {
          const k = budgetKey(p.sessionId);
          const r = store.reserve(k, tier, budget);
          budgetProblemNoted = undefined;
          reservedSpent = r.state.spent;
          if (r.outcome === "reserved") reservation = { key: k, id: r.id };
          else { decision = "deny"; reason = "budget_exhausted"; }
        } catch (e) { budgetProblem = problemOf(e); }
      }
      if (budgetProblem) { decision = "deny"; reason = "budget_state"; cost = 0; budgetStateProblem(p.sessionId, budgetProblem, tool); }
    }
    /* A step that asks a person only because it is outside (or past) the plan says so. */
    if (decision === "forward" && planned.raised && planned.code && planned.code !== "in_plan") reason = planned.code;
    /* A step handed back to a person says why: outside the plan, past it, or a step-up action inside it. */
    if (decision === "forward" && hb === "return_to_user" && planned.code) reason = planned.stepUp || planned.code === "in_plan" ? "return_to_user" : planned.code;
    if (hb === "return_to_user" && decision !== "forward") hb = "none";
    /* The budget hand-back: still a forward after every override above. Its reason wins (the plan code and the drift
       hand-back stay on the record in their own fields), and its spend summary goes with the plan's, if any. */
    const budgetBack = decision === "forward" && budgetSummary !== undefined;
    if (budgetBack) {
      reason = "budget_hand_back";
      extra = { ...extra, budgetHandBack: true, summary: typeof extra.summary === "string" ? `${extra.summary} ${budgetSummary}` : budgetSummary };
    }
    if (reason === "drift_exhausted") await halt(p.sessionId, "drift_exhausted");
    if (retryTripped) await retryTrip(p.sessionId, retryTripped);
    const options = p.options as PermissionOption[];
    let chosen: PermissionOption | undefined;
    if (decision === "allow") {
      chosen = pick(options, "allow_once");
      if (!chosen) { decision = "deny"; reason = "no_option"; }
    }
    const spent = reservedSpent ?? (decision === "deny" ? state.spent : spend(state, tier, budget).spent);
    const planCode = planned.code;
    const hbCode = hb !== "none" && (hb !== "exhausted" || reason === "drift_exhausted") ? hb : undefined;
    /* What the person reads with the approval: the plan's hand-back summary, the budget's, or both. */
    const handBackText = [hbCode && summary ? summary : undefined, budgetBack ? budgetSummary : undefined].filter(Boolean).join(" ") || undefined;
    const meta: DecisionMeta = { sessionId: p.sessionId, tool, kind: mapped.kind, tier, signals: mapped.signals, decision, reason, cost, scorer, attack: mapped.attack, ...(dialed.scoped ? { scoped: true } : {}), ...(planCode ? { plan: planCode } : {}), ...(who ? { agentHash: who.hash } : {}), ...(hbCode ? { handBack: hbCode } : {}), ...(st.intent ? { intent: st.intent } : {}), toolCallId: tc.toolCallId, ...(facts.rawInput !== undefined ? { params: facts.rawInput } : {}), facts: { kind: facts.kind, name: facts.name, title: facts.title, locations: facts.locations } };
    const cls = classOf({ decision, reason, signals: mapped.signals });
    extra = { ...extra, ...cls };
    recordDecision(span, { ...cls, kind: mapped.kind, tier, signals: mapped.signals, decision, reason, cost, spent, cap: budget.cap, scorer, ...(planCode ? { plan: planCode } : {}), ...(who ? { agentHash: who.hash } : {}), ...(hbCode ? { handBack: hbCode } : {}), ...(st.intent ? { intent: st.intent } : {}), ...(retryTripped ? { retry: retryTripped } : {}), ...(st.memory.mcp?.changed ? { mcpChange: st.memory.mcp.changed } : {}), ...(mcpToolAdded(st.memory.mcp, facts.name) ? { mcpTool: true } : {}) });
    opts.onDecision?.({ sessionId: p.sessionId, tool, kind: mapped.kind, tier, decision, reason, spent, cap: budget.cap, ...(dialed.scoped ? { scoped: true } : {}), ...(planCode ? { plan: planCode } : {}), ...(hbCode ? { handBack: hbCode } : {}), signals: [...mapped.signals], attack: [...mapped.attack] });

    if (decision !== "deny") st.deletesInARow = isDelete(mapped.signals) ? st.deletesInARow + 1 : 0;
    if (decision === "allow") {
      if (!store) setBudget(p.sessionId, spend(state, tier, budget));
      if (reservation) ran.set(ranKey(p.sessionId, tc.toolCallId), reservation);
      span.end();
      emitDecision(meta, spent);
      notePressure(p.sessionId, tool, cost, spent);
      await answer(msg.id, { outcome: { outcome: "selected", optionId: chosen!.optionId }, _meta: { burgee: { tier, reason, ...(dialed.scoped ? { scoped: true } : {}) } } }, extra);
    } else if (decision === "forward") {
      if (hbCode || budgetBack) noteStep(p.sessionId, tc.toolCallId, { kind: facts.kind ?? "other", result: "handed_back" });
      /* Reserve the points now; give them back if the person says no. (With a state file, reserved above.) */
      if (!store) setBudget(p.sessionId, spend(state, tier, budget));
      notePressure(p.sessionId, tool, cost, spent);
      if (opts.approvalHandler) {
        let outcome: ApprovalOutcome;
        let reviewer: string | undefined;
        let approvalId: string | undefined;
        /* ADR 0021: built after the decision, from the same rawInput; it cannot change the decision or the tier. */
        let display: ApprovalDisplay | undefined;
        if (opts.approvalDisplay) {
          try {
            const paramsHash = meta.params !== undefined && ledger?.hashParams ? ledger.hashParams(meta.params) : undefined;
            display = buildApprovalDisplay({ rawInput: facts.rawInput, locations: facts.locations, cwd, rule: cls.rule, ...(paramsHash ? { paramsHash } : {}), ...(ledger?.hashParams ? { hashParams: ledger.hashParams } : {}) });
          } catch {
            display = { status: "unavailable" };
          }
        }
        try {
          const answered = await opts.approvalHandler({
            sessionId: p.sessionId,
            tool,
            kind: mapped.kind,
            tier,
            signals: mapped.signals,
            cost,
            spent,
            cap: budget.cap,
            message: approvalText({ tool, kind: mapped.kind, tier, signals: mapped.signals, preset: cfg.preset, scoped: dialed.scoped, scopesDeclared, rule: cls.rule, ...(planCode ? { plan: planCode } : {}), ...(who ? { agent: who.label } : {}), ...(handBackText ? { handBack: handBackText } : {}) }),
            ...(display ? { display } : {}),
          });
          /* #242: a reviewer label rides with the answer only in its fixed 16-hex shape. */
          if (typeof answered === "string") outcome = answered;
          else {
            outcome = answered.outcome;
            if (typeof answered.reviewer === "string" && /^[0-9a-f]{16}$/.test(answered.reviewer)) reviewer = answered.reviewer;
            if (display && typeof answered.approval === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(answered.approval)) approvalId = answered.approval;
          }
        } catch {
          outcome = "reject";
        }
        let code: Parameters<typeof recordPersonAnswer>[1];
        let response: RequestPermissionResponse;
        const allowOnceOpt = pick(options, "allow_once");
        const allowAlwaysOpt = pick(options, "allow_always");
        const rejectOpt = pick(options, "reject_once");
        if (outcome === "allow_once" && allowOnceOpt) {
          code = "allow_once";
          response = { outcome: { outcome: "selected", optionId: allowOnceOpt.optionId }, _meta: { burgee: { tier, reason } } };
        } else if (outcome === "allow_always") {
          if ((eff.allowAlways === "downgrade" || isTainted(st.memory)) && allowOnceOpt) {
            code = "allow_always_downgraded";
            response = { outcome: { outcome: "selected", optionId: allowOnceOpt.optionId }, _meta: { burgee: { tier, reason } } };
          } else if (allowAlwaysOpt) {
            code = "allow_always";
            response = { outcome: { outcome: "selected", optionId: allowAlwaysOpt.optionId }, _meta: { burgee: { tier, reason } } };
          } else {
            code = "reject";
            response = rejectOpt
              ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId }, _meta: { burgee: { tier, reason: "no_option", message: REASON_TEXT.no_option } } }
              : { outcome: { outcome: "cancelled" }, _meta: { burgee: { tier, reason: "no_option", message: REASON_TEXT.no_option } } };
          }
        } else if (outcome === "cancelled") {
          code = "cancelled";
          response = rejectOpt
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId }, _meta: { burgee: { tier, reason, message: "Cancelled by approver." } } }
            : { outcome: { outcome: "cancelled" }, _meta: { burgee: { tier, reason } } };
        } else {
          code = "reject";
          response = rejectOpt
            ? { outcome: { outcome: "selected", optionId: rejectOpt.optionId }, _meta: { burgee: { tier, reason, message: "Rejected by approver." } } }
            : { outcome: { outcome: "cancelled" }, _meta: { burgee: { tier, reason } } };
        }
        let refusalTrip: { rule: string; count: number } | undefined;
        if (code === "reject" || code === "cancelled") {
          noteStep(p.sessionId, tc.toolCallId, { kind: facts.kind ?? "other", result: "refused" });
          refundStep(p.sessionId, tier, reservation);
          if (isDelete(mapped.signals) && st.deletesInARow > 0) st.deletesInARow--;
          refusalTrip = retryNoteRefusal(p.sessionId, tier, mapped.signals);
        } else {
          retryNoteYes(p.sessionId, tier, mapped.signals);
          if (reservation) ran.set(ranKey(p.sessionId, tc.toolCallId), reservation);
          if (budgetBack) ackBudget(p.sessionId);
        }
        const finalSpent = stateOf(p.sessionId).spent;
        recordPersonAnswer(span, code, finalSpent);
        span.end();
        emitDecision(meta, finalSpent, code, "reviewer", reviewer, display ? { ...(display.status !== "unavailable" && display.hash ? { displayHash: display.hash } : {}), ...(approvalId ? { approval: approvalId } : {}) } : undefined);
        await answer(msg.id, response, extra);
        if (refusalTrip) await retryTrip(p.sessionId, refusalTrip);
      } else {
        forwarded.set(key(msg.id), { sessionId: p.sessionId, tier, options, span, deleted: isDelete(mapped.signals), meta, factsKind: facts.kind ?? "other", ...(budgetBack ? { budgetBack: true } : {}), ...(reservation ? { res: reservation } : {}) });
        const full = fullActionOf(facts, cwd);
        await toClient.write(brand ? branded(msg, approvalText({ tool, kind: mapped.kind, tier, signals: mapped.signals, preset: cfg.preset, scoped: dialed.scoped, scopesDeclared, title: facts.title ?? undefined, ...full, rule: cls.rule, ...(planCode ? { plan: planCode } : {}), ...(who ? { agent: who.label } : {}), ...(handBackText ? { handBack: handBackText } : {}) }), tier, reason) : msg as AnyMessage);
      }
    } else {
      span.end();
      emitDecision(meta, spent);
      noteStep(p.sessionId, tc.toolCallId, { kind: facts.kind ?? "other", result: "refused" });
      /* A refusal of this action (not of the whole session) starts the retry count for its rule. */
      const refusalTrip = RETRY_COUNTED.has(reason) ? retryNoteRefusal(p.sessionId, tier, mapped.signals) : undefined;
      const reject = pick(options, "reject_once");
      await answer(msg.id, reject
        ? { outcome: { outcome: "selected", optionId: reject.optionId }, _meta: { burgee: { tier, reason, message: REASON_TEXT[reason] } } }
        : { outcome: { outcome: "cancelled" }, _meta: { burgee: { tier, reason, message: REASON_TEXT[reason] } } }, extra);
      if (refusalTrip) await retryTrip(p.sessionId, refusalTrip);
    }
  }

  /* The person's answer to a forwarded request. Downgrade "allow always" to "allow once" by default:
     a session grant would let later actions skip the gate. */
  function onPersonAnswer(msg: { id: string | number; result?: unknown; error?: unknown }, pending: Pending): AnyMessage {
    const outcome = (msg.result as RequestPermissionResponse | undefined)?.outcome;
    const optionId = outcome?.outcome === "selected" ? outcome.optionId : undefined;
    const option = pending.options.find((o) => o.optionId === optionId);
    let out: AnyMessage = msg as AnyMessage;
    let code: Parameters<typeof recordPersonAnswer>[1];
    if (msg.error !== undefined) code = "error";
    else if (outcome?.outcome === "cancelled" || !option) code = "cancelled";
    else if (option.kind === "allow_once") code = "allow_once";
    else if (option.kind === "allow_always") {
      const once = pick(pending.options, "allow_once");
      if ((eff.allowAlways === "downgrade" || isTainted(sessionOf(pending.sessionId).memory)) && once) {
        code = "allow_always_downgraded";
        out = { jsonrpc: "2.0", id: msg.id, result: { ...(msg.result as object), outcome: { outcome: "selected", optionId: once.optionId } } } as AnyMessage;
      } else code = "allow_always";
    } else code = "reject";
    if (code === "reject" || code === "cancelled" || code === "error") {
      noteStep(pending.sessionId, pending.meta.toolCallId, { kind: pending.factsKind, result: "refused" });
      refundStep(pending.sessionId, pending.tier, pending.res);
      const st = sessionOf(pending.sessionId);
      if (pending.deleted && st.deletesInARow > 0) st.deletesInARow--;
      const trip = retryNoteRefusal(pending.sessionId, pending.meta.tier, pending.meta.signals);
      if (trip) pendingTrips.set(pending.sessionId, trip);
    } else {
      retryNoteYes(pending.sessionId, pending.meta.tier, pending.meta.signals);
      if (pending.res && pending.meta.toolCallId) ran.set(ranKey(pending.sessionId, pending.meta.toolCallId), pending.res);
      if (pending.budgetBack) ackBudget(pending.sessionId);
    }
    const finalSpent = stateOf(pending.sessionId).spent;
    recordPersonAnswer(pending.span, code, finalSpent);
    pending.span.end();
    emitDecision(pending.meta, finalSpent, code);
    return out;
  }

  async function pumpFromClient(): Promise<void> {
    for await (const m of client.readable as unknown as AsyncIterable<AnyMessage>) {
      if (isResponse(m) && reads.has(key(m.id))) {
        const sid = reads.get(key(m.id))!;
        reads.delete(key(m.id));
        const content = (m.result as { content?: unknown } | undefined)?.content;
        if (typeof content === "string" && sessions.has(sid)) {
          const st = sessionOf(sid);
          try { st.memory = learnToolResult(st.memory, content); } catch (e) { internalError(sid, "read_result", e); }
          noteContext(sid);
        }
      }
      /* 1.2 MCP pinning: the client's answer to a tools/list the agent sent over ACP. Passed on unchanged. */
      if (isResponse(m) && mcpLists.has(key(m.id))) {
        const page = mcpLists.get(key(m.id))!;
        mcpLists.delete(key(m.id));
        onMcpList(page, m);
      }
      if (isResponse(m) && forwarded.has(key(m.id))) {
        const pending = forwarded.get(key(m.id))!;
        forwarded.delete(key(m.id));
        await toAgent.write(onPersonAnswer(m, pending));
        const trip = pendingTrips.get(pending.sessionId);
        if (trip) { pendingTrips.delete(pending.sessionId); await retryTrip(pending.sessionId, trip); }
        continue;
      }
      if (isRequest(m)) {
        const params = (m.params ?? {}) as { cwd?: unknown; sessionId?: unknown; modeId?: unknown; configId?: unknown; value?: unknown; mcpServers?: unknown };
        if (m.method === AGENT_METHODS.session_new || m.method === AGENT_METHODS.session_load || m.method === AGENT_METHODS.session_resume) {
          pendingNew.set(key(m.id), { cwd: typeof params.cwd === "string" ? params.cwd : undefined, sessionId: typeof params.sessionId === "string" ? params.sessionId : undefined, method: m.method, ...(mcpPin && Array.isArray(params.mcpServers) ? { servers: params.mcpServers } : {}) });
          if (mcpPin && Array.isArray(params.mcpServers)) nameMcp(params.mcpServers);
          if (m.method !== AGENT_METHODS.session_new && typeof params.cwd === "string" && typeof params.sessionId === "string") cwds.set(params.sessionId, params.cwd);
        }
        const sid = typeof params.sessionId === "string" ? params.sessionId : undefined;
        /* Refuse a switch into a mode that skips permission questions. */
        if (sid && ((m.method === AGENT_METHODS.session_set_mode && isFullAccess(sessionOf(sid), params.modeId))
          || (m.method === AGENT_METHODS.session_set_config_option && isFullAccess(sessionOf(sid), params.value)))) {
          notice({ sessionId: sid, code: "full_access_refused", action: "refuse" });
          await toClient.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "burgee: " + REASON_TEXT.full_access_mode } } as AnyMessage);
          continue;
        }
        /* After a self-check change, no session gets another turn, including one that is new. */
        if (sid && m.method === AGENT_METHODS.session_prompt && selfCheck()) await halt(sid, "self_changed");
        /* A stopped session gets no more turns. */
        if (sid && sessions.get(sid)?.halted && m.method === AGENT_METHODS.session_prompt) {
          await toClient.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "burgee: " + REASON_TEXT[sessions.get(sid)!.halted!] } } as AnyMessage);
          continue;
        }
        /* 1.1 outcome check: a prompt the agent gets starts a turn, which ends with the agent's answer to it. */
        if (sid && m.method === AGENT_METHODS.session_prompt) {
          startTurn(sid);
          prompts.set(key(m.id), sid);
          while (prompts.size > MAX_SEEN) prompts.delete(prompts.keys().next().value!);
        }
      }
      await toAgent.write(m);
    }
  }

  async function pumpFromAgent(): Promise<void> {
    for await (const m of agent.readable as unknown as AsyncIterable<AnyMessage>) {
      /* A request whose id is null (or any value but a string or a number), and a permission question with no id, cannot
         be matched to an answer: refused here, never passed to the editor unscored. */
      if ("method" in m && !isRequest(m) && ("id" in m || m.method === CLIENT_METHODS.session_request_permission)) {
        if ("id" in m) await toAgent.write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "burgee: a request needs a string or number id; refused (fail closed)" } } as unknown as AnyMessage);
        continue;
      }
      if (isRequest(m) && m.method === CLIENT_METHODS.session_request_permission) {
        await onPermission(m);
        continue;
      }
      if (isResponse(m) && prompts.has(key(m.id))) {
        const sid = prompts.get(key(m.id))!;
        prompts.delete(key(m.id));
        endTurn(sid, stopOf(m));
      }
      if (isResponse(m) && pendingNew.has(key(m.id))) {
        const req = pendingNew.get(key(m.id))!;
        pendingNew.delete(key(m.id));
        const r = m.result as { sessionId?: unknown } | undefined;
        const sid = typeof r?.sessionId === "string" ? r.sessionId : req.sessionId;
        if (sid && req.cwd) cwds.set(sid, req.cwd);
        /* Started in a mode that skips permission questions: refuse to run the session at all. */
        if (sid && r && learnModes(sessionOf(sid), r)) {
          sessionOf(sid).halted = "full_access_mode";
          notice({ sessionId: sid, code: "full_access_refused", action: "refuse" });
          await toClient.write({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "burgee: " + REASON_TEXT.full_access_mode } } as AnyMessage);
          continue;
        }
        /* 1.2 MCP pinning: the session's server list, once the agent accepted it. The first pins; a later one compares. */
        if (sid && m.error === undefined && m.result !== undefined && req.servers) {
          declareMcp(sid, req.servers);
          noteMcp(sid, (v) => learnMcpServers(v, req.servers!));
          /* A tools/list answered while the session was being set up: its pages, in order, now that the session exists. */
          for (const raw of req.servers) {
            const id = (raw as { serverId?: unknown } | null)?.serverId;
            const early = typeof id === "string" ? mcpEarly.get(id) : undefined;
            const server = typeof id === "string" ? mcpNames.get(id) : undefined;
            if (!early || server === undefined) continue;
            mcpEarly.delete(id as string);
            for (const pg of early) noteMcp(sid, (v) => learnMcpTools(v, server, pg.names, { first: pg.first, last: pg.last }));
          }
        }
      }
      /* 1.2 MCP pinning: a tools/list the agent sends to a server the client provides over ACP (mcp/message). */
      if (mcpPin && isRequest(m) && m.method === "mcp/message") {
        const p = (m.params ?? {}) as { serverId?: unknown; method?: unknown; params?: { cursor?: unknown } | null; sessionId?: unknown };
        if (p.method === "tools/list" && typeof p.serverId === "string") {
          mcpLists.set(key(m.id), { serverId: p.serverId, ...(typeof p.sessionId === "string" ? { sessionId: p.sessionId } : {}), first: p.params?.cursor === undefined || p.params?.cursor === null });
          while (mcpLists.size > MAX_SEEN) mcpLists.delete(mcpLists.keys().next().value!);
        }
      }
      if ("method" in m && m.method === CLIENT_METHODS.session_update) {
        const params = (m as { params?: { sessionId?: unknown; update?: Record<string, unknown> } }).params;
        const sid = typeof params?.sessionId === "string" ? params.sessionId : undefined;
        const u = params?.update;
        if (sid && u && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")) await onToolCallUpdate(sid, u);
        if (sid && u && claimCheck && u.sessionUpdate === "agent_message_chunk") noteMessage(sid, u);
        /* The agent switched itself into a mode that skips permission questions: stop the session. */
        if (sid && u && !cfg.allowFullAccess && ((u.sessionUpdate === "current_mode_update" && isFullAccess(sessionOf(sid), u.currentModeId))
          || (u.sessionUpdate === "config_option_update" && learnModes(sessionOf(sid), { configOptions: u.configOptions })))) {
          notice({ sessionId: sid, code: "full_access_refused", action: "halt" });
          await halt(sid, "full_access_mode");
        }
      }
      /* fs/read_text_file from the agent: a secret file read marks the session (taint rule a); the client's answer is scanned. */
      if (isRequest(m) && m.method === CLIENT_METHODS.fs_read_text_file) {
        const params = (m.params ?? {}) as { sessionId?: unknown; path?: unknown };
        if (typeof params.sessionId === "string" && typeof params.path === "string") {
          const st = sessionOf(params.sessionId);
          try { st.memory = learnToolRun(st.memory, { kind: "read", rawInput: { path: params.path } }, { cwd: cwds.get(params.sessionId) ?? opts.cwd }); }
          catch (e) { internalError(params.sessionId, "fs_read", e); }
          noteContext(params.sessionId);
          reads.set(key(m.id), params.sessionId);
          while (reads.size > MAX_SEEN) reads.delete(reads.keys().next().value!);
        }
      }
      /* fs/write_text_file from the agent: remember what it writes (the client decides whether to write it). */
      if (isRequest(m) && m.method === CLIENT_METHODS.fs_write_text_file) {
        const params = (m.params ?? {}) as { sessionId?: unknown; path?: unknown; content?: unknown };
        if (typeof params.sessionId === "string" && typeof params.path === "string" && typeof params.content === "string") {
          const st = sessionOf(params.sessionId);
          try { st.memory = learnToolCall(st.memory, { kind: "edit", rawInput: { path: params.path, content: params.content } }, { cwd: cwds.get(params.sessionId) ?? opts.cwd }); }
          catch (e) { internalError(params.sessionId, "fs_write", e); }
        }
      }
      await toClient.write(m);
    }
  }

  const fromClient = pumpFromClient().then(() => "client" as const);
  const fromAgent = pumpFromAgent().then(() => "agent" as const);
  const closedBy = await Promise.race([fromClient, fromAgent]);
  /* The side still open may fail once its partner is gone (a write to a closed pipe): nothing waits on it any more. */
  fromClient.catch(() => undefined);
  fromAgent.catch(() => undefined);
  const openPrompts = closedBy === "agent" ? prompts.size + pendingNew.size : 0;
  const openPermissions = closedBy === "agent" ? forwarded.size : 0;
  /* The agent stopped (it exited, was killed, or closed its output) while the editor still waits on it. Each permission
     question already shown to the editor is cancelled ($/cancel_request), so a late yes reaches nobody, and each open
     prompt (and session setup) gets an error instead of silence. The questions settle as cancelled below. */
  if (closedBy === "agent") {
    const tell = async (m: AnyMessage) => { try { await toClient.write(m); } catch { /* the editor is gone too */ } };
    for (const k of forwarded.keys()) await tell({ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: JSON.parse(k) } } as AnyMessage);
    for (const k of [...prompts.keys(), ...pendingNew.keys()]) await tell({ jsonrpc: "2.0", id: JSON.parse(k), error: { code: -32603, message: "burgee: " + AGENT_STOPPED_TEXT } } as AnyMessage);
  }
  /* One last check, so a change made after the last decision is still recorded before the ledger's head is printed. */
  selfCheck();
  /* A forwarded request still open when a side closes never runs: end its span as cancelled. */
  for (const p of forwarded.values()) {
    /* Budget v2: with a state file, its reservation is released (it never ran). */
    if (p.res) refundStep(p.sessionId, p.tier, p.res);
    const spent = stateOf(p.sessionId).spent;
    recordPersonAnswer(p.span, "cancelled", spent);
    p.span.end();
    emitDecision(p.meta, spent, "cancelled");
    noteStep(p.sessionId, p.meta.toolCallId, { kind: p.factsKind, result: "refused" });
  }
  /* Budget v2: a step allowed with no result yet may have run: its reservation settles (its points stay spent). */
  for (const [k, r] of ran) budgetOp(JSON.parse(k)[0] as string, () => store!.settle(r.key, r.id));
  ran.clear();
  /* A turn still open when a side closes (1.1 outcome check): recorded as unfinished. */
  for (const sessionId of sessions.keys()) endTurn(sessionId, "unfinished");
  /* The rotate list, once per session that saw a secret (1.1). Classes and counts only. */
  for (const sessionId of sessions.keys()) reportExposure(sessionId);
  /* Planned versus actual, once per session that had a plan. Counts and fixed codes only. */
  for (const [sessionId, st] of sessions) {
    if (!st.plan) continue;
    const d = driftSummary(st.plan, st.drift);
    recordDrift(d);
    opts.onDrift?.({ ...d, sessionId });
  }
  sessions.clear();
  budgets.clear();
  pressures.clear();
  budgetKeys.clear();
  forwarded.clear();
  reads.clear();
  prompts.clear();
  mcpLists.clear();
  mcpNames.clear();
  mcpSessions.clear();
  mcpEarly.clear();
  pendingNew.clear();
  await Promise.allSettled([toClient.close(), toAgent.close()]);
  return { closedBy, openPrompts, openPermissions };
}
