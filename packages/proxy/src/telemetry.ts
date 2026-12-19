/* One OpenTelemetry span per decision, through @opentelemetry/api only (bring your own SDK and exporter).
   Attribute names follow the OpenTelemetry semantic conventions for generative AI and for the
   Model Context Protocol (MCP): gen_ai.tool.name, gen_ai.tool.call.id, mcp.method.name, error.type.
   What is recorded is a closed set: fixed codes, numbers, and a tool label that must match a short
   identifier pattern. Never the title, the command, paths, arguments, or anything the agent wrote. */
import { trace, SpanKind, SpanStatusCode, type Span, type Tracer } from "@opentelemetry/api";
import { isMcpChange, type Decision, type DriftSummary, type McpChange, type PlanCode, type Reason, type Signal } from "./core/index.js";
import type { GateNotice } from "./proxy.js";

export const TRACER_NAME = "burgee";
export const VERSION = "1.3.0";
const ID = /^[A-Za-z0-9_.:-]{1,64}$/;

export const tracer = (): Tracer => trace.getTracer(TRACER_NAME, VERSION);

export function startDecisionSpan(tool: string, toolCallId: unknown): Span {
  const span = tracer().startSpan(`session/request_permission ${tool}`, { kind: SpanKind.SERVER });
  span.setAttribute("rpc.system", "jsonrpc");
  span.setAttribute("rpc.method", "session/request_permission");
  span.setAttribute("gen_ai.tool.name", tool);
  if (typeof toolCallId === "string" && ID.test(toolCallId)) span.setAttribute("gen_ai.tool.call.id", toolCallId);
  return span;
}

export type DecisionRecord = {
  actionClass?: string;
  rule?: string;
  kind: string;
  tier?: 1 | 2 | 3;
  signals?: readonly Signal[];
  decision: Decision;
  reason: Reason;
  cost: number;
  spent: number;
  cap: number;
  scorer: "local" | "remote" | "remote_fallback" | "none";
  /* With a declared plan: in_plan, outside_plan, or plan_expired. */
  plan?: PlanCode;
  /* With WAG: salted hash of the agent id (16 hex characters). Never the raw id or a token. */
  agentHash?: string;
  /* With a plan: the call was handed back to a person (return_to_user) or drifted once too often (exhausted). */
  handBack?: "return_to_user" | "exhausted";
  /* With a bound intent token: the first 16 hex characters of the token's SHA-256. Never the token. */
  intent?: string;
  /* 1.2 retry tripwire: on the decision that tripped it, the refused rule the agent kept retrying and how many retries. */
  retry?: { rule: string; count: number };
  /* 1.2 MCP pinning: the session's first MCP change (a fixed code), on every decision after it; and whether this call is
     to a tool that appeared mid-session. Codes only, never a server or tool name. */
  mcpChange?: McpChange;
  mcpTool?: boolean;
};

export function recordDecision(span: Span, r: DecisionRecord): void {
  if (r.agentHash && /^[0-9a-f]{16}$/.test(r.agentHash)) span.setAttribute("burgee.agent.hash", r.agentHash);
  span.setAttribute("burgee.kind", r.kind);
  if (r.tier !== undefined) span.setAttribute("burgee.tier", r.tier);
  if (r.signals) span.setAttribute("burgee.signals", [...r.signals]);
  span.setAttribute("burgee.decision", r.decision);
  span.setAttribute("burgee.reason", r.reason);
  span.setAttribute("burgee.cost", r.cost);
  span.setAttribute("burgee.budget.spent", r.spent);
  span.setAttribute("burgee.budget.cap", r.cap);
  span.setAttribute("burgee.scorer", r.scorer);
  if (r.plan) span.setAttribute("burgee.plan", r.plan);
  if (r.handBack) span.setAttribute("burgee.hand_back", r.handBack);
  if (r.intent && /^[0-9a-f]{16}$/.test(r.intent)) span.setAttribute("burgee.intent.id", r.intent);
  if (r.actionClass) span.setAttribute("burgee.action_class", r.actionClass);
  if (r.rule && /^[A-Za-z0-9_.:-]{1,64}$/.test(r.rule)) span.setAttribute("burgee.rule", r.rule);
  if (r.mcpChange && isMcpChange(r.mcpChange)) span.setAttribute("burgee.mcp.change", r.mcpChange);
  if (r.mcpTool) span.setAttribute("burgee.mcp.tool_added", true);
  if (r.retry && /^[A-Za-z0-9_.:-]{1,64}$/.test(r.retry.rule)) { span.setAttribute("burgee.retry.rule", r.retry.rule); span.setAttribute("burgee.retry.count", r.retry.count); }
  if (r.decision === "deny") {
    span.setAttribute("error.type", r.reason);
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
}

/* The person's answer to a forwarded request: a fixed code, never free text. */
export function recordPersonAnswer(span: Span, answer: "allow_once" | "allow_always" | "allow_always_downgraded" | "reject" | "cancelled" | "error", spent: number): void {
  span.setAttribute("burgee.person.answer", answer);
  span.setAttribute("burgee.budget.spent", spent);
  if (answer === "reject" || answer === "cancelled" || answer === "error") {
    span.setAttribute("error.type", answer === "reject" ? "person_rejected" : answer === "cancelled" ? "person_cancelled" : "client_error");
  }
}

/* Child span for a remote score: an MCP client call, named per the MCP conventions "{method} {tool}". */
export function startRemoteSpan(host: string): Span {
  const span = tracer().startSpan("tools/call score_action", { kind: SpanKind.CLIENT });
  span.setAttribute("mcp.method.name", "tools/call");
  span.setAttribute("gen_ai.tool.name", "score_action");
  span.setAttribute("gen_ai.operation.name", "execute_tool");
  span.setAttribute("server.address", host);
  return span;
}

/* A notice: something the gate saw outside a permission request (an action that ran without asking,
   a refused full-access mode, a stopped session). One short span with fixed codes only. */
export function recordNotice(n: GateNotice): void {
  const span = tracer().startSpan(`burgee ${n.code}`, { kind: SpanKind.INTERNAL });
  span.setAttribute("burgee.notice", n.code);
  if (n.tool && ID.test(n.tool)) span.setAttribute("gen_ai.tool.name", n.tool);
  if (n.kind) span.setAttribute("burgee.kind", n.kind);
  if (n.tier !== undefined) span.setAttribute("burgee.tier", n.tier);
  if (n.signals) span.setAttribute("burgee.signals", [...n.signals]);
  if (n.action) span.setAttribute("burgee.action", n.action);
  if (n.pressure) {
    span.setAttribute("burgee.cost_pressure", n.pressure);
    if (n.spent !== undefined) span.setAttribute("burgee.budget.spent", n.spent);
    if (n.cap !== undefined) span.setAttribute("burgee.budget.cap", n.cap);
  }
  if (n.credential) span.setAttribute("burgee.credential", n.credential);
  if (n.turn !== undefined) span.setAttribute("burgee.turn", n.turn);
  if (n.unresolved !== undefined) span.setAttribute("burgee.turn.unresolved_failed", n.unresolved);
  if (n.mcpChange) span.setAttribute("burgee.mcp.change", n.mcpChange);
  if (n.server !== undefined) span.setAttribute("burgee.mcp.server", n.server);
  if (n.mcpTool !== undefined) span.setAttribute("burgee.mcp.tool", n.mcpTool);
  if (n.budgetProblem) span.setAttribute("burgee.budget.state_problem", n.budgetProblem);
  if (n.code !== "unasked_action" && n.code !== "cost_pressure" && n.code !== "credential_exposed" && n.code !== "outcome_mismatch" && n.code !== "mcp_changed" || n.action === "halt" || (n.tier ?? 0) >= 3) {
    span.setAttribute("error.type", n.code);
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end();
}

/* A signed intent token was bound to a session, or refused. Fixed codes and the token's hash prefix only. */
export function recordIntent(e: { status: "verified" | "rejected"; reason: string; id?: string }): void {
  const span = tracer().startSpan("burgee intent_token", { kind: SpanKind.INTERNAL });
  span.setAttribute("burgee.notice", "intent_token");
  span.setAttribute("burgee.intent.status", e.status);
  if (ID.test(e.reason)) span.setAttribute("burgee.intent.reason", e.reason);
  if (e.id && /^[0-9a-f]{16}$/.test(e.id)) span.setAttribute("burgee.intent.id", e.id);
  if (e.status === "rejected") {
    span.setAttribute("error.type", "intent_token_rejected");
    span.setStatus({ code: SpanStatusCode.ERROR });
  }
  span.end();
}

/* Planned versus actual for one session with a declared plan, when the gate closes. Counts only: never the plan's
   commands, paths, or hosts, and never what the agent ran. */
export function recordDrift(d: DriftSummary): void {
  const span = tracer().startSpan("burgee plan_drift", { kind: SpanKind.INTERNAL });
  span.setAttribute("burgee.notice", "plan_drift");
  span.setAttribute("burgee.plan.planned", d.planned);
  span.setAttribute("burgee.plan.used", d.used);
  span.setAttribute("burgee.plan.calls", d.calls);
  span.setAttribute("burgee.plan.in_plan", d.inPlan);
  span.setAttribute("burgee.plan.outside_plan", d.outsidePlan);
  span.setAttribute("burgee.plan.plan_expired", d.planExpired);
  const kinds = Object.keys(d.outsideByKind).filter((k) => /^[a-z_]{1,32}$/.test(k)).sort();
  if (kinds.length) span.setAttribute("burgee.plan.outside_kinds", kinds);
  span.end();
}
