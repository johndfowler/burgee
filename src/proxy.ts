/* The gate. It sits between an Agent Client Protocol (ACP) client (your editor, or the terminal) and an
   ACP agent (fx, or any other). Every message passes through unchanged except one:
   the agent's session/request_permission request. burgee scores it and then
     - tier 1, within budget  -> answers "allow once" itself
     - tier 2, within budget  -> forwards it to the client, so a person decides
     - tier 3, or over budget -> answers "reject" itself
   Framing uses the ACP TypeScript SDK's ndJsonStream; message shapes are the SDK's types.
   Everything the gate does not understand passes through untouched, so ACP extensions keep working. */
import { context, trace } from "@opentelemetry/api";
import { z } from "zod";
import type { AnyMessage, RequestPermissionRequest, RequestPermissionResponse, PermissionOption, Stream } from "@agentclientprotocol/sdk";
import { CLIENT_METHODS, AGENT_METHODS } from "@agentclientprotocol/sdk";
import { decide, mapToolCall, newBudget, refund, score, spend, toolLabel, REASON_TEXT, type BudgetState, type Reason } from "./core/index.js";
import { budgetOf, policyOf, type GateConfig } from "./config.js";
import { recordDecision, recordPersonAnswer, startDecisionSpan } from "./telemetry.js";
import type { RemoteScorer } from "./remote.js";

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
};

export type GateOptions = {
  config: GateConfig;
  /* Is there a person on the client side who can answer? false in CI. */
  personAvailable?: boolean;
  remote?: RemoteScorer;
  /* Default working directory when the session did not name one. */
  cwd?: string;
  /* Called for every decision (the CLI prints a one-line summary to stderr). */
  onDecision?: (e: GateEvent) => void;
};

type Pending = { sessionId: string; tier: 1 | 2 | 3; options: PermissionOption[]; span: ReturnType<typeof startDecisionSpan> };
const key = (id: unknown) => JSON.stringify(id);
const isRequest = (m: AnyMessage): m is AnyMessage & { method: string; id: string | number; params?: unknown } =>
  "method" in m && "id" in m && m.id !== undefined && m.id !== null;
const isResponse = (m: AnyMessage): m is AnyMessage & { id: string | number; result?: unknown; error?: unknown } => !("method" in m) && "id" in m;

/* Wires two ACP streams together through the gate. `client` faces the editor, `agent` faces fx.
   Resolves when either side closes. */
export async function runGate(client: Stream, agent: Stream, opts: GateOptions): Promise<void> {
  const cfg = opts.config;
  const policy = policyOf(cfg);
  const budget = budgetOf(cfg);
  const personAvailable = opts.personAvailable ?? true;
  const toClient = client.writable.getWriter();
  const toAgent = agent.writable.getWriter();
  const budgets = new Map<string, BudgetState>();
  const cwds = new Map<string, string>();
  const pendingNew = new Map<string, string>(); /* client request id -> cwd, for session/new */
  const forwarded = new Map<string, Pending>(); /* agent request id -> pending human decision */

  const stateOf = (s: string) => budgets.get(s) ?? newBudget();

  const pick = (options: PermissionOption[], kind: "allow_once" | "reject_once"): PermissionOption | undefined =>
    options.find((o) => o.kind === kind) ?? (kind === "reject_once" ? options.find((o) => o.kind === "reject_always") : undefined);

  const answer = async (id: string | number, outcome: RequestPermissionResponse) => toAgent.write({ jsonrpc: "2.0", id, result: outcome } as AnyMessage);

  async function onPermission(msg: { id: string | number; params?: unknown }): Promise<void> {
    const parsed = PermissionParams.safeParse(msg.params);
    if (!parsed.success) {
      const span = startDecisionSpan("unknown", undefined);
      recordDecision(span, { kind: "unknown", decision: "deny", reason: "malformed_request", cost: 0, spent: 0, cap: budget.cap, scorer: "none" });
      span.end();
      opts.onDecision?.({ sessionId: "unknown", tool: "unknown", kind: "unknown", decision: "deny", reason: "malformed_request", spent: 0, cap: budget.cap });
      /* An error answer is a refusal to every ACP agent (fx: error, cancel, or malformed = deny). */
      await toAgent.write({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "burgee: " + REASON_TEXT.malformed_request } } as AnyMessage);
      return;
    }
    const p = parsed.data as unknown as RequestPermissionRequest & { toolCall: { name?: string | null; rawInput?: unknown } };
    const tc = p.toolCall;
    const tool = toolLabel({ kind: tc.kind, name: tc.name });
    const span = startDecisionSpan(tool, tc.toolCallId);
    const cwd = cwds.get(p.sessionId) ?? opts.cwd;
    const mapped = mapToolCall({ kind: tc.kind, name: tc.name, title: tc.title, rawInput: tc.rawInput, locations: tc.locations }, { cwd, routineCommands: cfg.routineCommands });
    let tier = score(mapped.answers).tier;
    let scorer: "local" | "remote" | "remote_fallback" = "local";
    if (opts.remote) {
      const remote = await context.with(trace.setSpan(context.active(), span), () => opts.remote!.score(mapped.answers));
      if (remote === undefined) scorer = "remote_fallback";
      else { scorer = "remote"; tier = Math.max(tier, remote) as 1 | 2 | 3; }
    }
    const state = stateOf(p.sessionId);
    let { decision, reason, cost } = decide(tier, state, policy, personAvailable);
    const options = p.options as PermissionOption[];
    let chosen: PermissionOption | undefined;
    if (decision === "allow") {
      chosen = pick(options, "allow_once");
      if (!chosen) { decision = "deny"; reason = "no_option"; }
    }
    const spent = decision === "deny" ? state.spent : spend(state, tier, budget).spent;
    recordDecision(span, { kind: mapped.kind, tier, signals: mapped.signals, decision, reason, cost, spent, cap: budget.cap, scorer });
    opts.onDecision?.({ sessionId: p.sessionId, tool, kind: mapped.kind, tier, decision, reason, spent, cap: budget.cap });

    if (decision === "allow") {
      budgets.set(p.sessionId, spend(state, tier, budget));
      span.end();
      await answer(msg.id, { outcome: { outcome: "selected", optionId: chosen!.optionId }, _meta: { burgee: { tier, reason } } });
    } else if (decision === "forward") {
      /* Reserve the points now; give them back if the person says no. */
      budgets.set(p.sessionId, spend(state, tier, budget));
      forwarded.set(key(msg.id), { sessionId: p.sessionId, tier, options, span });
      await toClient.write(msg as AnyMessage);
    } else {
      span.end();
      const reject = pick(options, "reject_once");
      await answer(msg.id, reject
        ? { outcome: { outcome: "selected", optionId: reject.optionId }, _meta: { burgee: { tier, reason, message: REASON_TEXT[reason] } } }
        : { outcome: { outcome: "cancelled" }, _meta: { burgee: { tier, reason, message: REASON_TEXT[reason] } } });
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
      if (cfg.allowAlways === "downgrade" && once) {
        code = "allow_always_downgraded";
        out = { jsonrpc: "2.0", id: msg.id, result: { ...(msg.result as object), outcome: { outcome: "selected", optionId: once.optionId } } } as AnyMessage;
      } else code = "allow_always";
    } else code = "reject";
    if (code === "reject" || code === "cancelled" || code === "error") budgets.set(pending.sessionId, refund(stateOf(pending.sessionId), pending.tier, budget));
    recordPersonAnswer(pending.span, code, stateOf(pending.sessionId).spent);
    pending.span.end();
    return out;
  }

  async function pumpFromClient(): Promise<void> {
    for await (const m of client.readable as unknown as AsyncIterable<AnyMessage>) {
      if (isResponse(m) && forwarded.has(key(m.id))) {
        const pending = forwarded.get(key(m.id))!;
        forwarded.delete(key(m.id));
        await toAgent.write(onPersonAnswer(m, pending));
        continue;
      }
      if (isRequest(m)) {
        const params = (m.params ?? {}) as { cwd?: unknown; sessionId?: unknown };
        if (m.method === AGENT_METHODS.session_new && typeof params.cwd === "string") pendingNew.set(key(m.id), params.cwd);
        if ((m.method === AGENT_METHODS.session_load || m.method === AGENT_METHODS.session_resume) && typeof params.cwd === "string" && typeof params.sessionId === "string") cwds.set(params.sessionId, params.cwd);
      }
      await toAgent.write(m);
    }
  }

  async function pumpFromAgent(): Promise<void> {
    for await (const m of agent.readable as unknown as AsyncIterable<AnyMessage>) {
      if (isRequest(m) && m.method === CLIENT_METHODS.session_request_permission) {
        await onPermission(m);
        continue;
      }
      if (isResponse(m) && pendingNew.has(key(m.id))) {
        const sid = (m.result as { sessionId?: unknown } | undefined)?.sessionId;
        if (typeof sid === "string") cwds.set(sid, pendingNew.get(key(m.id))!);
        pendingNew.delete(key(m.id));
      }
      await toClient.write(m);
    }
  }

  await Promise.race([pumpFromClient(), pumpFromAgent()]);
  /* A forwarded request still open when a side closes never runs: end its span as cancelled. */
  for (const p of forwarded.values()) { recordPersonAnswer(p.span, "cancelled", stateOf(p.sessionId).spent); p.span.end(); }
  forwarded.clear();
  await Promise.allSettled([toClient.close(), toAgent.close()]);
}
