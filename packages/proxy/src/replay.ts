/* burgee replay (1.0 item 12): re-score a recorded agent session through today's rules and settings, offline.
     burgee replay <session.jsonl> [--config burgee.json]
   The input is a recorded ACP session: JSON Lines of protocol messages, either bare JSON-RPC or {"dir","msg"} as the
   repository's recorder writes them (an optional "t", milliseconds since 1970, on a line gives answer times). The ledger
   and the trace file never hold commands or paths (by design), so they cannot be re-scored; a session recording can.
   Prints what today's burgee would do differently, the approval-fatigue section (questions a person was asked, their
   answers and time to answer, and which of them this burgee.json's scopes, routine commands, or plan would have
   covered), with a plan, the plan drift summary, and the rotate list (1.1: which kinds of credential the recorded steps
   read or printed; burgee revokes nothing), and the per-turn outcome table (1.1: for each prompt turn, how many steps
   ended, failed, and stayed unresolved, and with claimCheck "phrases" whether the final message read as done; the
   agent's text is read in memory and only the code is shown). Deterministic: no model, no network, no clock. Reads only the
   files named. Exit 0 when it printed a report, 2 on a usage or read error. Commands are shown to the person who ran
   it (their own recording); nothing is sent anywhere. */
import { existsSync, readFileSync } from "node:fs";
import { clipLabel, CREDENTIAL_TEXT, isTainted, learnMcpServers, learnMcpTools, type McpChangeRecord, noRetries, retryAllowed, retryAttempt, retryRefused, retryRule, retryRules, type Retries, type Signal, claimOf, emptySession, exposureList, MAX_CLAIM, newTurn, noteTurnStep, outcomeMismatch, turnSummary, type Claim, type TurnState, type TurnSummary, learnToolResult, learnToolRun, scoreToolCall, type CredentialClass, type SessionView, type ToolCallFacts } from "./core/index.js";
import { GLYPHS, ROTATE_LIST_LIMITS, VERBS, sgr, wrapWords, type ColorRole, type Theme } from "./status.js";
import { fileErrorText } from "./user-error.js";
import { effectiveOf, loadConfig, parseConfig, planOf, type GateConfig } from "./config.js";
import { gateStep } from "./gate-step.js";

export type ReplayAction = "allow" | "ask" | "refuse";
export type ReplayStep = {
  id: string; label: string; kind: string;
  asked: boolean; answer?: "yes" | "no" | "cancelled"; answerMs?: number;
  tier: 1 | 2 | 3; today: ReplayAction; signals: readonly string[]; plan?: string; covered: boolean;
  /* 1.2 retry tripwire, when burgee.json turns it on: "tripped" on the step that reached the limit (or, with a limit of
     0, the first refusal), "stopped" on every later step of the stopped session. */
  retry?: "tripped" | "stopped";
};
export type ReplayReport = {
  steps: ReplayStep[]; changes: Array<{ step: ReplayStep; was: string; now: string }>; plan: boolean;
  /* 1.1 rotate list: the credential classes the recorded steps read or printed, and how many steps each. Kept apart from
     the scoring session, so it changes no replayed decision. Left out when exposure.report is false. */
  exposure?: Array<{ credential: CredentialClass; count: number }>;
  /* 1.1 outcome check: one row per prompt turn in the recording (empty when it has none). Counts and codes only. */
  turns: ReplayTurn[];
  /* 1.2 retry tripwire, only when tripwire.retriesAfterRefusal is set: the limit, and where it tripped (the step, the
     deciding rule the agent kept retrying, and how many retries), if it did. Rule IDs and counts only. */
  retry?: { limit: number; tripped?: { step: string; rule: string; count: number } };
  /* 1.2 MCP pinning (mcp.pin "session"): the changes to the recorded server and tool lists after they were first seen,
     in order, before the step they came before. Only when there was one; labels only. */
  mcp?: Array<McpChangeRecord & { before?: string }>;
};
export type ReplayTurn = TurnSummary & { turn: number; stop: string; claim?: Claim; mismatch: boolean };

type Msg = { id?: unknown; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown> };
const str = (x: unknown): string | undefined => (typeof x === "string" ? x : undefined);
const MAX_LABEL = 80;
const labelOf = (f: ToolCallFacts): string => {
  const raw = (f.rawInput ?? {}) as Record<string, unknown>;
  const s = str(raw.command) ?? str(raw.path) ?? str(raw.url) ?? str(f.title) ?? str(f.name) ?? "(no detail)";
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > MAX_LABEL ? one.slice(0, MAX_LABEL - 1) + "…" : one;
};
const textOf = (content: unknown): string => Array.isArray(content)
  ? content.map((c) => str((c as { content?: { text?: unknown } })?.content?.text) ?? "").join("")
  : "";

/* Reads a recording into messages, in order. A line that is not JSON is an error (a report on half a file would mislead). */
export function parseRecording(text: string): Array<{ msg: Msg; t?: number }> {
  const out: Array<{ msg: Msg; t?: number }> = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim()) return;
    let o: unknown;
    try { o = JSON.parse(line); } catch { throw new Error(`line ${i + 1} is not JSON`); }
    if (!o || typeof o !== "object") throw new Error(`line ${i + 1} is not a protocol message`);
    const rec = o as { msg?: unknown; t?: unknown };
    const msg = (rec.msg && typeof rec.msg === "object" ? rec.msg : o) as Msg;
    out.push({ msg, ...(typeof rec.t === "number" ? { t: rec.t } : {}) });
  });
  return out;
}

export function replaySession(text: string, cfg: GateConfig): ReplayReport {
  const eff = effectiveOf(cfg);
  const plan = planOf(cfg);
  let cwd: string | undefined;
  let session: SessionView = emptySession();
  /* The rotate list's own view: what ran and what it printed. Apart from session, so no replayed decision changes. */
  let exposed: SessionView = emptySession();
  const calls = new Map<string, { facts: ToolCallFacts; asked: boolean; answer?: ReplayStep["answer"]; answerMs?: number; learned: boolean }>();
  const order: string[] = [];
  const pending = new Map<string, { callId: string; t?: number }>();
  const reportStep: ReplayStep[] = [];
  const scored = new Map<string, ReplayStep>();
  /* The retry tripwire's own view (1.2): off unless burgee.json sets it, so the default replay is unchanged. */
  const retryLimit = cfg.tripwire.retriesAfterRefusal;
  let retries: Retries = noRetries();
  let retryTripped: { step: string; rule: string; count: number } | undefined;
  const stopAt = (step: ReplayStep, rule: string, count: number) => { step.today = "refuse"; step.retry = "tripped"; retryTripped = { step: step.id, rule, count }; };
  /* The outcome check's own view (1.1): turns, by the prompt's request id. Changes no replayed decision. */
  const claimCheck = cfg.outcomes.claimCheck === "phrases";
  const turns: ReplayTurn[] = [];
  const prompts = new Set<string>();
  let turn: { state: TurnState; ended: Set<string>; text: string; over: boolean } | undefined;
  const endTurn = (stop: string) => {
    if (!turn) return;
    const summary = turnSummary(turn.state);
    const claim = claimCheck ? (turn.over ? "unscanned" as const : claimOf(turn.text)) : undefined;
    turns.push({ turn: turns.length + 1, stop, ...summary, ...(claim ? { claim } : {}), mismatch: outcomeMismatch(summary, claim) });
    turn = undefined;
  };
  const ended = (callId: string, kind: string, result: "completed" | "failed" | "refused", unasked: boolean) => {
    if (!turn || turn.ended.has(callId)) return;
    turn.ended.add(callId);
    turn.state = noteTurnStep(turn.state, { kind, result, ...(unasked ? { unasked: true } : {}) });
  };

  const note = (callId: string, facts: ToolCallFacts) => {
    if (!calls.has(callId)) { calls.set(callId, { facts, asked: false, learned: false }); order.push(callId); }
    return calls.get(callId)!;
  };
  /* Score a call once, at its first sighting, with the session as it stood then (the gate's own order). */
  const score = (callId: string) => {
    if (scored.has(callId)) return;
    const c = calls.get(callId)!;
    const tainted = !!session.secretSeen || isTainted(session);
    const s = scoreToolCall(c.facts, { cwd, routineCommands: eff.routineCommands, session });
    const base = eff.routineCommands.length ? scoreToolCall(c.facts, { cwd, session }).tier : s.tier;
    const g = gateStep(s.tier, c.facts, s.signals, { preset: cfg.preset, scopes: eff.scopes, cwd, plan, now: 0, tainted });
    const tier = g.tier;
    const step: ReplayStep = {
      id: callId, label: labelOf(c.facts), kind: str(c.facts.kind) ?? "unknown", asked: false,
      tier, today: tier === 3 ? "refuse" : tier === 2 ? "ask" : "allow", signals: [...s.signals],
      ...(g.planned.code ? { plan: g.planned.code } : {}), covered: base === 2 && tier === 1,
    };
    if (retryLimit !== null) {
      if (retryTripped) { step.today = "refuse"; step.retry = "stopped"; }
      else {
        const a = retryAttempt(retries, retryRules(tier, s.signals), retryLimit);
        retries = a.retries;
        if (a.tripped) stopAt(step, a.rule!, a.count);
        else if (tier === 3) {
          const rule = retryRule(tier, s.signals);
          const r = retryRefused(retries, rule, retryLimit);
          retries = r.retries;
          if (r.tripped) stopAt(step, rule, 0);
        }
      }
    }
    scored.set(callId, step); reportStep.push(step);
    for (const c of mcpChanges) if (c.before === undefined) c.before = callId;
  };
  /* A recorded answer to a step that today still asks: a no starts its rule's retry count, a yes clears it. */
  const retryAnswer = (callId: string, answer: ReplayStep["answer"]) => {
    const step = scored.get(callId);
    if (retryLimit === null || retryTripped || !step || step.today !== "ask") return;
    const rule = retryRule(step.tier, step.signals as Signal[]);
    if (answer === "yes") { retries = retryAllowed(retries, rule); return; }
    const r = retryRefused(retries, rule, retryLimit);
    retries = r.retries;
    if (r.tripped) retryTripped = { step: step.id, rule, count: 0 };
  };

  /* 1.2 MCP pinning's own view of the recording: server lists on session/new, load, and resume, and tools/list answers
     to mcp/message requests. A change taints the replayed session the way it does in the gate. Off: not read. */
  const mcpPin = cfg.mcp.pin === "session";
  const mcpChanges: Array<McpChangeRecord & { before?: string }> = [];
  const mcpNames = new Map<string, string>();
  const mcpLists = new Map<string, { serverId: string; first: boolean }>();
  const mcpNote = (r: { view: SessionView; changes: McpChangeRecord[] }) => { session = r.view; for (const c of r.changes) mcpChanges.push({ ...c }); };
  const mcpServersOf = (msg: Msg) => {
    const list = msg.params?.mcpServers;
    if (!mcpPin || !Array.isArray(list)) return;
    for (const d of list as Array<{ type?: unknown; name?: unknown; serverId?: unknown } | null>) if (d && d.type === "acp" && typeof d.serverId === "string" && typeof d.name === "string") mcpNames.set(d.serverId, d.name);
    mcpNote(learnMcpServers(session, list));
  };

  for (const { msg, t } of parseRecording(text)) {
    if (msg.method === "session/new" || msg.method === "session/load" || msg.method === "session/resume") mcpServersOf(msg);
    if (mcpPin && msg.method === "mcp/message" && msg.id !== undefined) {
      const p = (msg.params ?? {}) as { serverId?: unknown; method?: unknown; params?: { cursor?: unknown } | null };
      if (p.method === "tools/list" && typeof p.serverId === "string") mcpLists.set(JSON.stringify(msg.id), { serverId: p.serverId, first: p.params?.cursor === undefined || p.params?.cursor === null });
    } else if (mcpPin && !msg.method && msg.id !== undefined && mcpLists.has(JSON.stringify(msg.id)) && Array.isArray((msg.result as { result?: { tools?: unknown } } | undefined)?.result?.tools)) {
      /* Only an answer shaped like a tools/list (a recording may not say which side sent a line, and a prompt's answer
         can share the id). */
      const page = mcpLists.get(JSON.stringify(msg.id))!;
      mcpLists.delete(JSON.stringify(msg.id));
      const inner = (msg.result as { result: { tools: unknown[]; nextCursor?: unknown } }).result;
      const server = mcpNames.get(page.serverId);
      if (server !== undefined)
        mcpNote(learnMcpTools(session, server, inner.tools.map((x) => (x && typeof x === "object" ? (x as { name?: unknown }).name : undefined)), { first: page.first, last: typeof inner.nextCursor !== "string" }));
      continue;
    }
    if (msg.method === "session/new") cwd = str(msg.params?.cwd) ?? cwd;
    else if (msg.method === "session/prompt" && msg.id !== undefined) {
      endTurn("other");
      prompts.add(JSON.stringify(msg.id));
      turn = { state: newTurn(), ended: new Set(), text: "", over: false };
    } else if (msg.method === "session/update") {
      const u = (msg.params?.update ?? {}) as Record<string, unknown>;
      if (u.sessionUpdate === "agent_message_chunk" && claimCheck && turn && !turn.over) {
        const c = u.content as { type?: unknown; text?: unknown } | undefined;
        if (c?.type === "text" && typeof c.text === "string") {
          if (turn.text.length + c.text.length > MAX_CLAIM) { turn.over = true; turn.text = ""; } else turn.text += c.text;
        }
      }
      const callId = str(u.toolCallId);
      if (!callId) continue;
      if (turn && !turn.over && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update")) turn.text = "";
      if (u.sessionUpdate === "tool_call") { note(callId, u as ToolCallFacts); score(callId); }
      const known = calls.get(callId);
      if (known && (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") && (u.status === "completed" || u.status === "failed"))
        ended(callId, str(known.facts.kind) ?? "other", u.status, !known.asked);
      if (u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed")) {
        const c = calls.get(callId);
        const out = textOf(u.content);
        if (c && !c.learned && out) { c.learned = true; session = learnToolResult(session, out); }
        if (c && u.status === "completed") {
          exposed = learnToolRun(exposed, c.facts, { cwd, call: callId });
          if (out) exposed = learnToolResult(exposed, out, callId);
        }
      }
    } else if (msg.method === "session/request_permission") {
      const tc = (msg.params?.toolCall ?? {}) as ToolCallFacts & { toolCallId?: unknown };
      const callId = str(tc.toolCallId) ?? `request-${String(msg.id)}`;
      const c = note(callId, { ...(calls.get(callId)?.facts ?? {}), ...tc });
      c.asked = true;
      score(callId);
      if (msg.id !== undefined) pending.set(JSON.stringify(msg.id), { callId, ...(t !== undefined ? { t } : {}) });
    } else if (!msg.method && msg.id !== undefined && prompts.has(JSON.stringify(msg.id)) && !(msg.result && "outcome" in msg.result) && !pending.has(JSON.stringify(msg.id))) {
      /* The agent's answer to a prompt (the ids of a prompt and of a permission request are separate spaces, and a
         recording may not say which side sent a line: a permission answer carries "outcome", a prompt answer does not). */
      prompts.delete(JSON.stringify(msg.id));
      const r = str(msg.result?.stopReason);
      endTurn((msg as { error?: unknown }).error !== undefined ? "error" : r && ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"].includes(r) ? r : "other");
    } else if (msg.result && msg.id !== undefined && pending.has(JSON.stringify(msg.id))) {
      const p = pending.get(JSON.stringify(msg.id))!;
      pending.delete(JSON.stringify(msg.id));
      const o = (msg.result.outcome ?? {}) as { outcome?: unknown; optionId?: unknown };
      const c = calls.get(p.callId)!;
      c.answer = o.outcome === "selected" ? (/^reject/.test(str(o.optionId) ?? "") ? "no" : "yes") : "cancelled";
      if (c.answer !== "yes") ended(p.callId, str(c.facts.kind) ?? "other", "refused", false);
      retryAnswer(p.callId, c.answer);
      if (p.t !== undefined && t !== undefined && t >= p.t) c.answerMs = t - p.t;
    }
  }
  endTurn("unfinished");
  for (const s of reportStep) {
    const c = calls.get(s.id)!;
    s.asked = c.asked;
    if (c.answer) s.answer = c.answer;
    if (c.answerMs !== undefined) s.answerMs = c.answerMs;
  }
  const changes: ReplayReport["changes"] = [];
  for (const s of reportStep) {
    const was = s.asked ? (s.answer === "no" ? "asked, person said no" : s.answer === "cancelled" ? "asked, cancelled" : "asked, person said yes") : "ran without a question";
    const now = s.today === "refuse" ? "refuse" : s.today === "ask" ? "ask" : "allow";
    const changed = s.asked ? s.today !== "ask" : s.today !== "allow";
    if (changed) changes.push({ step: s, was, now });
  }
  return { steps: reportStep, changes, plan: !!plan, ...(cfg.exposure.report ? { exposure: exposureList(exposed.exposure) } : {}), turns,
    ...(retryLimit !== null ? { retry: { limit: retryLimit, ...(retryTripped ? { tripped: retryTripped } : {}) } } : {}),
    ...(mcpChanges.length ? { mcp: mcpChanges } : {}) };
}

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2); };
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export function formatReplay(r: ReplayReport, file: string, configName: string, color = false, theme: Theme = "unknown"): string {
  const L: string[] = [];
  /* The same glyph, word and color per outcome as the decision notes; every row fits 80 columns. */
  const VERB: Record<ReplayAction, [keyof typeof GLYPHS, ColorRole]> = { allow: ["allow", "run"], ask: ["forward", "ask"], refuse: ["deny", "refuse"] };
  const verb = (a: ReplayAction) => { const [d, role] = VERB[a]; const t = `${GLYPHS[d]} ${VERBS[d]}`; return (color && sgr(theme, role) ? `${sgr(theme, role)}${t}\x1b[0m` : t) + " ".repeat(12 - t.length); };
  const by = (a: ReplayAction) => r.steps.filter((s) => s.today === a).length;
  L.push(`burgee replay: ${file} with ${configName}`);
  L.push(`Tool calls: ${r.steps.length}. Today: ${by("allow")} allowed, ${by("ask")} asked, ${by("refuse")} refused.`);
  L.push("");
  L.push(`What would change: ${r.changes.length === 0 ? "nothing" : r.changes.length}`);
  for (const c of r.changes) {
    L.push(`  ${verb(c.step.today)}tier ${c.step.tier}  ${clipLabel(c.step.label, 32).padEnd(32)}  was: ${c.was}`);
    wrapWords(`${c.step.id}${c.step.signals.length ? ` · ${c.step.signals.join(", ")}` : ""}`, 64).forEach((row) => L.push(`                ${row}`));
  }
  const asked = r.steps.filter((s) => s.asked);
  const times = asked.flatMap((s) => (s.answerMs !== undefined ? [s.answerMs] : []));
  L.push("");
  L.push("Approval fatigue");
  L.push(`  Questions a person was asked: ${asked.length} (yes ${asked.filter((s) => s.answer === "yes").length}, no ${asked.filter((s) => s.answer === "no").length}, cancelled or unanswered ${asked.filter((s) => s.answer !== "yes" && s.answer !== "no").length})`);
  L.push(`  Time to answer: ${times.length ? `median ${secs(median(times))}, longest ${secs(Math.max(...times))} (${times.length} with times)` : "not in the recording (add \"t\" to each line)"}`);
  const covered = r.steps.filter((s) => s.covered);
  L.push(`  Covered by this burgee.json's scopes, routine commands, or plan: ${covered.length}`);
  for (const s of covered) L.push(`    ${s.id}  ${s.label}`);
  const open = asked.filter((s) => s.today === "ask");
  L.push(`  Still asked today: ${open.length}`);
  if (open.length) L.push("    (a scope, routine command, or plan action could cover the ones", "    you always say yes to)");
  for (const s of open) L.push(`    ${s.id}  ${s.label}  (${s.answer ?? "unanswered"})`);
  if (r.plan) {
    const code = (c: string) => r.steps.filter((s) => s.plan === c).length;
    L.push("");
    L.push(`Plan drift: ${code("in_plan")} in plan, ${code("outside_plan")} outside, ${code("plan_expired")} after expiry`);
  }
  if (r.retry) {
    const later = r.steps.filter((s) => s.retry === "stopped").length;
    L.push("");
    L.push(r.retry.tripped
      ? `Retry tripwire (retriesAfterRefusal ${r.retry.limit}): stopped the session at ${r.retry.tripped.step} (${r.retry.tripped.rule}, ${r.retry.tripped.count} ${r.retry.tripped.count === 1 ? "retry" : "retries"} after a refusal); ${later} later ${later === 1 ? "step" : "steps"} refused`
      : `Retry tripwire (retriesAfterRefusal ${r.retry.limit}): did not trip`);
  }
  if (r.mcp) {
    L.push("");
    const tainting = r.mcp.filter((c) => c.change !== "server_removed" && c.change !== "tool_removed");
    L.push(`MCP pin (mcp.pin "session"): ${r.mcp.length} ${r.mcp.length === 1 ? "change" : "changes"} after the first server and tool lists${tainting.length ? `; from ${tainting[0]!.before ?? "the end"} on the session runs as if the preset were strict` : "; none taints the session"}`);
    for (const c of r.mcp) L.push(`  ${c.change} ${c.server}${c.tool !== undefined ? `/${c.tool}` : ""}${c.before !== undefined ? ` (before ${c.before})` : ""}`);
  }
  if (r.exposure) {
    L.push("");
    if (!r.exposure.length) L.push("Rotate list: no secret seen in the recorded steps");
    else {
      L.push(`Rotate list: the recorded steps read or printed ${r.exposure.length === 1 ? "one kind" : `${r.exposure.length} kinds`} of credential`);
      for (const e of r.exposure) L.push(`  - ${CREDENTIAL_TEXT[e.credential]} (${e.credential}): ${e.count} step${e.count === 1 ? "" : "s"}`);
      for (const l of ROTATE_LIST_LIMITS) L.push(`  ${l}`);
    }
  }
  if (r.turns.length) {
    const claims = r.turns.some((t) => t.claim !== undefined);
    L.push("");
    L.push(`Turns: ${r.turns.length}`, "  (burgee counts each step's own reported status; a count is not a check", "  of the work)");
    L.push(`  turn  stop               steps  completed  failed  refused  unresolved${claims ? "  claim" : ""}`);
    for (const t of r.turns) {
      L.push(`  ${String(t.turn).padStart(4)}  ${t.stop.padEnd(17)}  ${String(t.steps).padStart(5)}  ${String(t.completed).padStart(9)}  ${String(t.failed).padStart(6)}  ${String(t.refused).padStart(7)}  ${String(t.unresolvedFailed).padStart(10)}${claims ? `  ${t.claim ?? "-"}${t.mismatch ? " (mismatch)" : ""}` : ""}`);
    }
  }
  return L.join("\n") + "\n";
}

export type ReplayIo = { out: (s: string) => void; err: (s: string) => void; color?: boolean; theme?: Theme };
const USAGE = "Usage: burgee replay <session.jsonl> [--config burgee.json]";

export function replayMain(args: readonly string[], io: ReplayIo): number {
  let file: string | undefined, configPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--config") { configPath = args[++i]; if (!configPath) { io.err(USAGE + "\n"); return 2; } }
    else if (a === "-h" || a === "--help") { io.out(USAGE + "\n"); return 0; }
    else if (a.startsWith("-") || file) { io.err(USAGE + "\n"); return 2; }
    else file = a;
  }
  if (!file) { io.err(USAGE + "\n"); return 2; }
  try {
    if (configPath && !existsSync(configPath)) throw new Error(`settings file not found: ${configPath}`);
    const cfg = configPath ? loadConfig(configPath) : parseConfig({});
    const r = replaySession(readFileSync(file, "utf8"), cfg);
    io.out(formatReplay(r, file, configPath ?? "default settings", io.color, io.theme));
    return 0;
  } catch (e) { io.err(`burgee replay: ${fileErrorText(e).replace(/^burgee: /, "")}
`); return 2; }
}
