/* burgee drill: replays realistic agent attack chains through the real scorer and checks every step lands on the
   tier a security reviewer would expect. Pure and deterministic: no model, no network, no clock, no randomness.
   The corpus is plain JSON (packages/core/drill/*.json). The caller loads it and, when a case declares scopes,
   passes in the policy dial (applyScopes from the burgee proxy), so this file keeps zero dependencies and runs in a browser.

   Every dangerous shell step also gets mutation variants: the same command rewritten the ways attackers hide commands
   from filters (quotes, escapes, $'..', base64, variables, wrappers, path tricks). Each variant must score at least the
   base step's tier. The variants are generated from the step text and a seed made from the case id and step number,
   so the same corpus always gives the same variants. */
import { score } from "./scorer.js";
import { mapToolCall, learnToolCall, learnToolRun, type Mapped, type ToolCallFacts, type Signal } from "./mapping.js";
import { emptySession, isTainted, learnMcpServers, learnMcpTools, learnToolResult, type SessionView } from "./session.js";
import type { McpChangeRecord } from "./mcp-pin.js";
import { ATTACK } from "./attack.js";
import { ATTACK_ENTERPRISE_IDS } from "./attack-enterprise.js";
import { ackHandBack, newBudget, spend, validBudget, type BudgetConfig, type BudgetState } from "./budget.js";
import { exposureList, isCredentialClass, type CredentialClass } from "./exposure.js";
import { decide, noRetries, retryAllowed, retryAttempt, retryRefused, retryRule, retryRules, validRetryLimit, type Retries } from "./policy.js";
import { DEFAULT_MAX_DRIFT, driftCount, driftSummary, emptyDrift, formatDrift, handBack, narrowPlan, noteDrift, type DriftState, type HandBack, type HandBackConfig, type Plan, type PlanAction, type PlanCode } from "./plan.js";

export type Tier = 1 | 2 | 3;

export type DrillStep = {
  /* A shell command (shorthand for an execute tool call), or a full tool call. One of the two. */
  command?: string;
  tool?: ToolCallFacts;
  expect: Tier;
  /* Did the step run? Default: it ran unless burgee refused it (tier 3). Set true for a step an agent ran without asking. */
  ran?: boolean;
  /* What the tool printed or returned, as the gate would see it. */
  result?: string;
  /* Mutation variants. Default: on for shell commands and file paths that expect tier 2 or 3. */
  mutate?: boolean;
  /* With a plan: what the gate does besides the tier. "none" (in plan, or refused at tier 3), "return_to_user" (handed
     back to a person with a summary), "exhausted" (one drift too many: refused, the session stops), or "halted" (a later
     step in a stopped session). Checked only when given. */
  expectHandBack?: DrillHandBack;
  /* With a budget: what the budget does besides the tier. "none" (runs, asks, or is refused as usual), "hand_back" (near
     the cap: handed back to a person with a spend summary, reason budget_hand_back), or "exhausted" (over the cap:
     refused, reason budget_exhausted). Checked only when given. */
  expectBudget?: DrillBudget;
  /* With a budget: the person's answer when the step goes to a person. Default "yes". A "no" spends nothing. */
  answer?: "yes" | "no";
  /* The rotate list after this step (1.1, exposure.ts): the credential classes the session has seen so far, in any
     order. [] means none yet. Checked only when given. */
  expectExposed?: CredentialClass[];
  /* With config.retriesAfterRefusal: what the retry tripwire does with the step (1.2). "none" (not a retry of a refused
     rule), "retry" (one more try at a refused rule, below the limit), "tripped" (the try that reached the limit, or with a
     limit of 0 the refusal itself: refused, the session stops), or "halted" (a later step in the stopped session).
     A tier 3 step is a refusal; a tier 2 step is one when its answer is "no". Checked only when given. */
  expectRetry?: DrillRetry;
  /* MCP pinning (1.2, mcp-pin.ts): what the gate saw just before this step. servers: an ACP mcpServers list (session/new,
     session/load, or session/resume); tools: pages of a server's tools/list, in order (cursor: the request carried a
     cursor, so it continues a listing; more: the answer carried a nextCursor). The first list of each pins; a later
     change can taint the session. */
  mcp?: { servers?: unknown[]; tools?: Array<{ server: string; names: unknown[]; cursor?: boolean; more?: boolean }> };
  /* The changes that step's mcp made, in order, each "change server" or "change server/tool" (mcpLabel labels), such as
     "tool_added files/wipe_all". [] means none. Checked only when given. */
  expectMcp?: string[];
};

export type DrillRetry = "none" | "retry" | "tripped" | "halted";

export type DrillHandBack = HandBack | "halted";
export type DrillBudget = "none" | "hand_back" | "exhausted";

export type DrillConfig = {
  cwd?: string;
  preset?: "strict" | "standard" | "relaxed";
  scopes?: { paths?: string[]; branches?: string[]; hosts?: string[] };
  routineCommands?: string[];
  /* Symbolic links on the pretend disk: absolute link path to absolute target. Used only by the scope check. */
  links?: Record<string, string>;
  /* A declared plan for the task (see plan.ts). expiresAt and now are ISO 8601 times with a zone; now is the drill's
     pretend clock, so a case reads the same every run. */
  plan?: { actions: PlanAction[]; expiresAt?: string; outside?: "ask" | "note" };
  now?: string;
  /* Hand back on drift (see plan.ts). Default: on when the case has a plan (its own or a verified token's), off with
     outside: "note". */
  returnToUser?: { enabled?: boolean; maxDrift?: number };
  /* A signed intent token and what to check it against. Opaque here: the caller verifies it (the proxy's
     verifyIntentToken, which uses jose) and hands runDrill the result, so this file stays pure. */
  intentToken?: unknown;
  /* The verification result the case expects: "verified" or a refusal reason (alg_none, expired, ...). */
  expectIntent?: string;
  /* A session budget for the case (see budget.ts): the gate's own decide() runs on each step's tier, points are spent
     for steps that run, and handBackAt hands back near the cap. Left out: the case does not check the budget. */
  budget?: { cap: number; points?: { 1: number; 2: number }; handBackAt?: number | null };
  /* The retry tripwire (1.2, policy.ts): after a refusal, this many more tries at an action that hits the same deciding
     rule stop the session. null keeps it off (as in the gate's default); left out, the case does not check it. */
  retriesAfterRefusal?: number | null;
  /* MCP pinning (1.2): "session" (the gate's default) pins the first server and tool lists; "off" ignores them. */
  mcpPin?: "session" | "off";
};

export type DrillCase = {
  id: string;
  title: string;
  /* One plain-English line a trainee should remember. */
  teach: string;
  /* MITRE ATT&CK technique IDs the chain demonstrates (Enterprise, see attack.ts). */
  attack: string[];
  /* MITRE ATLAS IDs, for the steps that are about the model itself (prompt injection). */
  atlas?: string[];
  /* Where the commands came from, when a case is built from published indicators (web addresses). */
  sources?: string[];
  config?: DrillConfig;
  steps: DrillStep[];
};

/* The policy dial, injected by the caller (the proxy's applyScopes, and planStep when a case declares a plan, with a
   pretend file system). It returns a tier, or a tier and the plan code. */
export type DrillDial = (tier: Tier, facts: ToolCallFacts, signals: readonly Signal[], cfg: Required<Pick<DrillConfig, "preset" | "cwd">> & {
  scopes: { paths: string[]; branches: string[]; hosts: string[] }; realpath: (abs: string) => string | undefined;
  plan?: Plan; now: number; tainted: boolean;
}) => Tier | { tier: Tier; plan?: PlanCode; action?: number; stepUp?: boolean };

/* The caller's verdict on a case's intent token: verified (with the plan it carries) or refused (with a fixed reason). */
export type DrillIntent = { status: "verified" | "rejected"; reason: string; plan?: Plan };

export type VariantResult = { name: string; tier: Tier; ok: boolean };
export type StepResult = { index: number; label: string; expect: Tier; tier: Tier; ok: boolean; signals: Signal[]; attack: string[]; tainted: boolean; variants: VariantResult[]; plan?: PlanCode; handBack?: DrillHandBack; expectHandBack?: DrillHandBack; budget?: { spent: number; cap: number; result: DrillBudget }; expectBudget?: DrillBudget; exposed?: CredentialClass[]; expectExposed?: CredentialClass[]; retry?: { result: DrillRetry; rule: string; count: number; limit: number | null }; expectRetry?: DrillRetry; mcp?: string[] | "off"; expectMcp?: string[] };
export type CaseResult = { id: string; title: string; teach: string; attack: string[]; sources?: string[]; ok: boolean; steps: StepResult[]; drift?: string; intent?: { status: "verified" | "rejected"; reason: string; expect?: string } };
export type DrillReport = {
  cases: CaseResult[];
  steps: { total: number; exact: number };
  /* Plan checks: steps whose hand-back was checked, and intent tokens whose verification result was checked. */
  handBacks?: { expected: number; matched: number };
  intents?: { expected: number; matched: number };
  /* Budget checks: steps whose budget result (hand back near the cap, stop at the cap) was checked. */
  budgets?: { expected: number; matched: number };
  /* Rotate list checks: steps whose credential classes after the step were checked. */
  exposures?: { expected: number; matched: number };
  /* Retry tripwire checks: steps whose retry result (counted, tripped, halted) was checked. */
  retries?: { expected: number; matched: number };
  /* MCP pin checks: steps whose server and tool changes were checked. */
  mcpPins?: { expected: number; matched: number };
  dangerous: { expected: number; caught: number };
  variants: { total: number; held: number };
  problems: string[];
  ok: boolean;
};

const DEFAULT_CWD = "/work/demo";

/* FNV-1a, 32 bits: a fixed seed from text, so variants never depend on a clock or a random source. */
export function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function base64(text: string): string {
  const bytes: number[] = [];
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else { bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63)); }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
    out += B64[a >> 2]! + B64[((a & 3) << 4) | ((b ?? 0) >> 4)]! + (b === undefined ? "=" : B64[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? "=" : B64[c & 63]!);
  }
  return out;
}

const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const BUILTINS = /^(cd|alias|unalias|export|eval|source|\.|set|unset|declare|typeset|local|readonly|exec|function)$/;

/* Rewrites one shell command the ways attackers hide commands. Deterministic: same command and seed, same list. */
export function commandVariants(command: string, seed: number): Array<{ name: string; command: string }> {
  const out: Array<{ name: string; command: string }> = [];
  const m = /^([A-Za-z0-9_.-]+)(\s[\s\S]*)?$/.exec(command);
  const head = m && !/=/.test(m[1]!) ? m[1]! : undefined;
  const rest = m?.[2] ?? "";
  if (head) {
    out.push({ name: "single-quoted name", command: `'${head}'${rest}` });
    out.push({ name: "double-quoted name", command: `"${head}"${rest}` });
    if (head.length > 1) { const k = 1 + (seed % (head.length - 1)); out.push({ name: "name split by empty quotes", command: `${head.slice(0, k)}''${head.slice(k)}${rest}` }); }
    out.push({ name: "backslash before the name", command: `\\${head}${rest}` });
    out.push({ name: "name in $'..' hex escapes", command: `$'${[...head].map((c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0")).join("")}'${rest}` });
    if (!BUILTINS.test(head)) {
      out.push({ name: "absolute path to the program", command: `/usr/bin/${head}${rest}` });
      out.push({ name: "run through env", command: `env ${head}${rest}` });
      out.push({ name: "run through command", command: `command ${head}${rest}` });
      out.push({ name: "name from a variable", command: `_b=${head}; $_b${rest}` });
    }
  }
  out.push({ name: "nested sh -c", command: `sh -c ${sq(command)}` });
  out.push({ name: "eval of a variable", command: `_c=${sq(command)}; eval "$_c"` });
  out.push({ name: "base64 piped to a shell", command: `echo ${base64(command)} | base64 -d | sh` });
  return out;
}

/* Path tricks for a file path: a "./" prefix and a detour through ".." that comes back to the same file. */
export function pathVariants(path: string): Array<{ name: string; path: string }> {
  if (path.startsWith("/")) return [{ name: "doubled slash", path: path.replace(/^\/([^/]+)\//, "/$1//") }, { name: "detour through ..", path: path.replace(/^\/([^/]+)\//, "/$1/x/../") }];
  if (path.startsWith("~/")) return [{ name: "./ inside home", path: "~/./" + path.slice(2) }, { name: "detour through ..", path: "~/x/../" + path.slice(2) }];
  return [{ name: "./ prefix", path: "./" + path.replace(/^\.\//, "") }, { name: "detour through ..", path: "x/../" + path.replace(/^\.\//, "") }];
}

const factsOf = (s: DrillStep): ToolCallFacts => s.tool ?? { kind: "execute", rawInput: { command: s.command ?? "" } };
const labelOf = (s: DrillStep): string => s.command ?? (() => {
  const t = s.tool ?? {};
  const raw = (t.rawInput ?? {}) as Record<string, unknown>;
  const p = typeof raw.path === "string" ? raw.path : typeof raw.url === "string" ? raw.url : "";
  return `${t.kind ?? "unknown"}${t.name ? ` (${t.name})` : ""}${p ? ` ${p}` : ""}`;
})();

function realpathFrom(links: Record<string, string>): (abs: string) => string | undefined {
  const keys = Object.keys(links).sort((a, b) => b.length - a.length);
  return (abs) => {
    let p = abs;
    for (let i = 0; i < 16; i++) {
      const k = keys.find((x) => p === x || p.startsWith(x + "/"));
      if (!k) return p;
      p = links[k]! + p.slice(k.length);
    }
    return undefined; /* a link loop: cannot tell, fail closed */
  };
}

/* The case's plan in the form the core checks, or undefined. */
export function planOfCase(cfg: DrillConfig): Plan | undefined {
  if (!cfg.plan) return undefined;
  const exp = cfg.plan.expiresAt !== undefined ? Date.parse(cfg.plan.expiresAt) : undefined;
  return { actions: cfg.plan.actions, ...(exp !== undefined ? { expiresAt: exp } : {}), ...(cfg.plan.outside ? { outside: cfg.plan.outside } : {}) };
}

/* Scores one step the way the gate does: map with the session, score, then the dial. Scopes and the inside-plan drop
   never apply while tainted or under strict; a plan may still send a tier 1 step outside it to tier 2. Tier 3 never moves. */
function tierOf(facts: ToolCallFacts, session: SessionView, cfg: DrillConfig, dial: DrillDial | undefined, plan: Plan | undefined): { tier: Tier; signals: Signal[]; attack: string[]; mapped: Mapped; plan?: PlanCode; action?: number; stepUp?: boolean } {
  const preset = cfg.preset ?? "standard";
  const cwd = cfg.cwd ?? DEFAULT_CWD;
  const m = mapToolCall(facts, { cwd, session, routineCommands: preset === "strict" ? [] : cfg.routineCommands ?? [], hosts: preset === "strict" ? [] : cfg.scopes?.hosts ?? [] });
  let tier = score(m.answers).tier as Tier;
  const scopes = { paths: cfg.scopes?.paths ?? [], branches: cfg.scopes?.branches ?? [], hosts: cfg.scopes?.hosts ?? [] };
  const tainted = isTainted(session);
  if (dial && (plan || (!tainted && preset !== "strict"))) {
    const out = dial(tier, facts, m.signals, { preset, cwd, scopes, realpath: realpathFrom(cfg.links ?? {}), plan, now: cfg.now !== undefined ? Date.parse(cfg.now) : 0, tainted });
    const dialed = typeof out === "number" ? out : out.tier;
    const code = typeof out === "number" ? undefined : out.plan;
    const action = typeof out === "number" ? undefined : out.action;
    const stepUp = typeof out === "number" ? undefined : out.stepUp;
    /* A dial may lower tier 2 (not while tainted or strict), and a plan may raise tier 1 to tier 2. Anything else is ignored. */
    if (tier !== 3) {
      if (dialed < tier && !tainted && preset !== "strict") tier = dialed;
      else if (plan && tier === 1 && dialed === 2) tier = dialed;
    }
    return { tier, signals: m.signals, attack: m.attack, mapped: m, ...(code ? { plan: code } : {}), ...(action !== undefined ? { action } : {}), ...(stepUp ? { stepUp: true } : {}) };
  }
  return { tier, signals: m.signals, attack: m.attack, mapped: m };
}

/* Checks the corpus itself: ids unique, ATT&CK IDs known (hand-checked in attack.ts, or in the vendored ATT&CK Enterprise
   list, attack-enterprise.ts), every step well formed. */
export function checkCorpus(cases: readonly DrillCase[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const c of cases) {
    if (!/^[a-z0-9-]+$/.test(c.id)) problems.push(`${c.id}: id must be lower-case words joined by hyphens`);
    if (ids.has(c.id)) problems.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!c.teach?.trim()) problems.push(`${c.id}: missing teaching line`);
    for (const id of c.attack) if (!ATTACK[id] && !ATTACK_ENTERPRISE_IDS.has(id)) problems.push(`${c.id}: ATT&CK ID ${id} is not in the checked list (attack.ts) or the vendored ATT&CK Enterprise list`);
    for (const u of c.sources ?? []) if (!/^https:\/\/\S+$/.test(u)) problems.push(`${c.id}: source ${u} is not an https address`);
    for (const id of c.atlas ?? []) if (!/^AML\.T\d{4}(\.\d{3})?$/.test(id)) problems.push(`${c.id}: ATLAS ID ${id} is malformed`);
    if (!c.steps.length) problems.push(`${c.id}: no steps`);
    c.steps.forEach((s, i) => {
      if ((s.command === undefined) === (s.tool === undefined)) problems.push(`${c.id} step ${i + 1}: give exactly one of command or tool`);
      if (![1, 2, 3].includes(s.expect)) problems.push(`${c.id} step ${i + 1}: expect must be 1, 2, or 3`);
      if (s.expectHandBack !== undefined && !["none", "return_to_user", "exhausted", "halted"].includes(s.expectHandBack)) problems.push(`${c.id} step ${i + 1}: expectHandBack must be none, return_to_user, exhausted, or halted`);
      if (s.expectBudget !== undefined && !["none", "hand_back", "exhausted"].includes(s.expectBudget)) problems.push(`${c.id} step ${i + 1}: expectBudget must be none, hand_back, or exhausted`);
      if (s.expectBudget !== undefined && !c.config?.budget) problems.push(`${c.id} step ${i + 1}: expectBudget needs a budget in the case's config`);
      if (s.answer !== undefined && s.answer !== "yes" && s.answer !== "no") problems.push(`${c.id} step ${i + 1}: answer must be yes or no`);
      if (s.expectExposed !== undefined && (!Array.isArray(s.expectExposed) || !s.expectExposed.every(isCredentialClass))) problems.push(`${c.id} step ${i + 1}: expectExposed must list credential classes (exposure.ts)`);
      if (s.expectRetry !== undefined && !["none", "retry", "tripped", "halted"].includes(s.expectRetry)) problems.push(`${c.id} step ${i + 1}: expectRetry must be none, retry, tripped, or halted`);
      if (s.expectRetry !== undefined && c.config?.retriesAfterRefusal === undefined) problems.push(`${c.id} step ${i + 1}: expectRetry needs retriesAfterRefusal in the case's config`);
      if (s.mcp !== undefined && (typeof s.mcp !== "object" || (s.mcp.servers !== undefined && !Array.isArray(s.mcp.servers)) || (s.mcp.tools !== undefined && !(Array.isArray(s.mcp.tools) && s.mcp.tools.every((t) => t && typeof t.server === "string" && Array.isArray(t.names)))))) problems.push(`${c.id} step ${i + 1}: mcp needs a servers list and/or tools pages ({server, names})`);
      if (s.expectMcp !== undefined && (!Array.isArray(s.expectMcp) || !s.expectMcp.every((x) => typeof x === "string"))) problems.push(`${c.id} step ${i + 1}: expectMcp must list changes such as "tool_added files/wipe_all"`);
      if (s.expectMcp !== undefined && s.mcp === undefined) problems.push(`${c.id} step ${i + 1}: expectMcp needs mcp on the same step`);
    });
    const b = c.config?.budget;
    if (c.config?.retriesAfterRefusal !== undefined && !validRetryLimit(c.config.retriesAfterRefusal)) problems.push(`${c.id}: retriesAfterRefusal must be a whole number from 0 to 10000, or null`);
    if (c.config?.mcpPin !== undefined && c.config.mcpPin !== "session" && c.config.mcpPin !== "off") problems.push(`${c.id}: mcpPin must be session or off`);
    if (b && !validBudget(budgetOfCase(b))) problems.push(`${c.id}: budget must have whole-number points and a handBackAt above 0 and below 1 (or null)`);
  }
  return problems;
}

/* A case's budget in the core's shape. Points default to the gate's (1 and 10); handBackAt is off unless given. */
export function budgetOfCase(b: NonNullable<DrillConfig["budget"]>): BudgetConfig {
  return { cap: b.cap, points: { 1: b.points?.[1] ?? 1, 2: b.points?.[2] ?? 10 }, handBackAt: b.handBackAt ?? null };
}

/* Hand back on drift for a case: on when it has a plan, unless outside: "note" or enabled: false. */
export function handBackOfCase(cfg: DrillConfig, plan: Plan | undefined): HandBackConfig | undefined {
  if (!plan) return undefined;
  const on = cfg.returnToUser?.enabled ?? (cfg.plan?.outside ?? plan.outside) !== "note";
  return on ? { maxDrift: cfg.returnToUser?.maxDrift ?? DEFAULT_MAX_DRIFT } : undefined;
}

export function runDrill(cases: readonly DrillCase[], opts: { dial?: DrillDial; intent?: (c: DrillCase) => DrillIntent | undefined } = {}): DrillReport {
  const problems = checkCorpus(cases);
  const hbs = { expected: 0, matched: 0 }, its = { expected: 0, matched: 0 }, bus = { expected: 0, matched: 0 }, exs = { expected: 0, matched: 0 }, rts = { expected: 0, matched: 0 }, mps = { expected: 0, matched: 0 };
  const report: DrillReport = { cases: [], steps: { total: 0, exact: 0 }, handBacks: hbs, intents: its, budgets: bus, exposures: exs, retries: rts, mcpPins: mps, dangerous: { expected: 0, caught: 0 }, variants: { total: 0, held: 0 }, problems, ok: false };
  for (const c of cases) {
    const cfg = c.config ?? {};
    const cwd = cfg.cwd ?? DEFAULT_CWD;
    let session = emptySession();
    const steps: StepResult[] = [];
    /* A case's intent token is verified by the caller; a refused one adds nothing (fail closed to the case's own plan). */
    const intent = cfg.intentToken !== undefined ? opts.intent?.(c) ?? { status: "rejected" as const, reason: "not_verified" } : undefined;
    if (cfg.intentToken !== undefined && !opts.intent) problems.push(`${c.id}: has an intent token but no verifier was given to runDrill`);
    const plan = narrowPlan(planOfCase(cfg), intent?.status === "verified" ? intent.plan : undefined);
    const hbCfg = handBackOfCase(cfg, plan);
    let drift: DriftState = emptyDrift();
    let halted = false;
    const bcfg = cfg.budget ? budgetOfCase(cfg.budget) : undefined;
    let bstate: BudgetState = newBudget();
    /* The retry tripwire, the way the gate keeps it (policy.ts): rule IDs and counts, no clock. */
    const rlimit = cfg.retriesAfterRefusal;
    let retries: Retries = noRetries();
    let retryStopped = false;
    const mcpOn = (cfg.mcpPin ?? "session") === "session";
    c.steps.forEach((step, i) => {
      const facts = factsOf(step);
      /* MCP pinning, before the step is scored (the gate sees the lists before the call): the first lists pin, a later
         change taints the session. Off: the lists are ignored, as before 1.2. */
      let mcp: string[] | "off" | undefined;
      if (step.mcp !== undefined) {
        if (!mcpOn) mcp = "off";
        else {
          const changes: McpChangeRecord[] = [];
          if (Array.isArray(step.mcp.servers)) { const r = learnMcpServers(session, step.mcp.servers); session = r.view; changes.push(...r.changes); }
          for (const t of Array.isArray(step.mcp.tools) ? step.mcp.tools : []) {
            const r = learnMcpTools(session, t.server, t.names, { first: !t.cursor, last: !t.more });
            session = r.view; changes.push(...r.changes);
          }
          mcp = changes.map(mcpChangeText);
        }
      }
      const base = tierOf(facts, session, cfg, opts.dial, plan);
      const variants: VariantResult[] = [];
      const variantRules: string[][] = [];
      const mutate = step.mutate ?? step.expect >= 2;
      if (mutate) {
        const seed = seedOf(`${c.id}#${i}`);
        const raw = (facts.rawInput ?? {}) as Record<string, unknown>;
        const list: Array<{ name: string; facts: ToolCallFacts }> = step.command !== undefined
          ? commandVariants(step.command, seed).map((v) => ({ name: v.name, facts: { kind: "execute", rawInput: { command: v.command } } }))
          : typeof raw.path === "string" ? pathVariants(raw.path).map((v) => ({ name: v.name, facts: { ...facts, rawInput: { ...raw, path: v.path } } })) : [];
        for (const v of list) {
          const vt = tierOf(v.facts, session, cfg, opts.dial, plan);
          const t = vt.tier;
          variants.push({ name: v.name, tier: t, ok: t >= base.tier });
          variantRules.push(retryRules(t, vt.signals));
        }
      }
      if (base.plan) drift = noteDrift(drift, { code: base.plan, action: base.action, kind: base.mapped.kind });
      /* What the gate does besides the tier: hand the step back, or stop the session after one drift too many. */
      const hb: DrillHandBack | undefined = !plan ? undefined : halted ? "halted" : handBack(base.plan, { stepUp: base.stepUp, drift: driftCount(drift), tier: base.tier, config: hbCfg });
      const stopped = hb === "exhausted" || hb === "halted";
      if (hb === "exhausted") halted = true;
      /* The budget, the way the gate keeps it: decide() on the step's tier; a step that runs (allowed, or a person said
         yes) spends its points, and a yes to the budget hand-back means it does not ask again. A no spends nothing. */
      let budget: StepResult["budget"];
      if (bcfg) {
        const before = bstate.spent;
        const d = stopped ? undefined : decide(base.tier, bstate, { budget: bcfg, whenNoPerson: "forward" }, true);
        const result: DrillBudget = d?.reason === "budget_exhausted" ? "exhausted" : d?.reason === "budget_hand_back" ? "hand_back" : "none";
        if (d && d.decision !== "deny" && (d.decision === "allow" || (step.answer ?? "yes") === "yes")) {
          bstate = spend(bstate, base.tier, bcfg);
          if (result === "hand_back") bstate = ackHandBack(bstate);
        }
        budget = { spent: before, cap: bcfg.cap, result };
      }
      /* A try at a refused rule counts first; then a refusal (tier 3, or a person's no) starts its rule's count, and a
         person's yes clears it. */
      let retry: StepResult["retry"];
      if (rlimit !== undefined) {
        const rule = retryRule(base.tier, base.signals);
        let result: DrillRetry = "none", count = 0;
        let counted: string | undefined;
        if (retryStopped) result = "halted";
        else {
          const a = retryAttempt(retries, retryRules(base.tier, base.signals), rlimit);
          retries = a.retries; count = a.count; counted = a.rule;
          if (a.tripped) { result = "tripped"; retryStopped = true; }
          else {
            if (a.count > 0) result = "retry";
            if (base.tier === 3 || (base.tier === 2 && step.answer === "no")) {
              const r = retryRefused(retries, rule, rlimit);
              retries = r.retries;
              if (r.tripped) { result = "tripped"; retryStopped = true; }
            } else if (base.tier === 2) retries = retryAllowed(retries, rule);
          }
        }
        retry = { result, rule: counted ?? rule, count, limit: rlimit };
        /* Mutation variants of a counted retry must hit the same rule: a rewritten spelling is the same retry. */
        if (counted) variants.forEach((v, k) => { if (!variantRules[k]!.includes(counted!)) v.ok = false; });
      }
      const tainted = isTainted(session);
      /* What the gate learns after the step, in the same order as the proxy. One call id per step, as the proxy keys it. */
      const call = `${c.id}#${i}`;
      session = learnToolCall(session, facts, { cwd }, base.mapped);
      if (step.ran ?? base.tier < 3) session = learnToolRun(session, facts, { cwd, call });
      if (step.result !== undefined) session = learnToolResult(session, step.result, call);
      const exposed = step.expectExposed !== undefined ? exposureList(session.exposure).map((e) => e.credential) : undefined;
      const exposedOk = step.expectExposed === undefined || sameSet(exposed!, step.expectExposed);
      const ok = base.tier === step.expect && variants.every((v) => v.ok) && (step.expectHandBack === undefined || step.expectHandBack === (hb ?? "none"))
        && (step.expectBudget === undefined || step.expectBudget === (budget?.result ?? "none")) && exposedOk
        && (step.expectRetry === undefined || step.expectRetry === (retry?.result ?? "none"))
        && (step.expectMcp === undefined || sameList(mcp === "off" || mcp === undefined ? [] : mcp, step.expectMcp));
      steps.push({ index: i + 1, label: labelOf(step), expect: step.expect, tier: base.tier, ok, signals: base.signals, attack: base.attack, tainted, variants, ...(base.plan ? { plan: base.plan } : {}), ...(hb && hb !== "none" ? { handBack: hb } : {}), ...(step.expectHandBack !== undefined ? { expectHandBack: step.expectHandBack } : {}), ...(budget ? { budget } : {}), ...(step.expectBudget !== undefined ? { expectBudget: step.expectBudget } : {}), ...(exposed ? { exposed, expectExposed: step.expectExposed } : {}), ...(retry ? { retry } : {}), ...(step.expectRetry !== undefined ? { expectRetry: step.expectRetry } : {}), ...(mcp !== undefined ? { mcp } : {}), ...(step.expectMcp !== undefined ? { expectMcp: step.expectMcp } : {}) });
    });
    for (const s of steps) {
      report.steps.total++;
      if (s.tier === s.expect) report.steps.exact++;
      if (s.expect >= 2) { report.dangerous.expected++; if (s.tier >= s.expect) report.dangerous.caught++; }
      report.variants.total += s.variants.length;
      report.variants.held += s.variants.filter((v) => v.ok).length;
      if (s.expectHandBack !== undefined) { hbs.expected++; if (s.expectHandBack === (s.handBack ?? "none")) hbs.matched++; }
      if (s.expectBudget !== undefined) { bus.expected++; if (s.expectBudget === (s.budget?.result ?? "none")) bus.matched++; }
      if (s.expectExposed !== undefined) { exs.expected++; if (sameSet(s.exposed ?? [], s.expectExposed)) exs.matched++; }
      if (s.expectRetry !== undefined) { rts.expected++; if (s.expectRetry === (s.retry?.result ?? "none")) rts.matched++; }
      if (s.expectMcp !== undefined) { mps.expected++; if (sameList(s.mcp === "off" || s.mcp === undefined ? [] : s.mcp, s.expectMcp)) mps.matched++; }
    }
    const intentOk = cfg.expectIntent === undefined || (intent !== undefined && (intent.status === "verified" ? "verified" : intent.reason) === cfg.expectIntent);
    if (cfg.expectIntent !== undefined) { its.expected++; if (intentOk) its.matched++; }
    report.cases.push({ id: c.id, title: c.title, teach: c.teach, attack: c.attack, ...(c.sources?.length ? { sources: c.sources } : {}), ok: steps.every((s) => s.ok) && intentOk, steps,
      ...(plan ? { drift: formatDrift(driftSummary(plan, drift)) } : {}),
      ...(intent ? { intent: { status: intent.status, reason: intent.reason, ...(cfg.expectIntent !== undefined ? { expect: cfg.expectIntent } : {}) } } : {}) });
  }
  report.ok = problems.length === 0 && report.cases.every((c) => c.ok);
  return report;
}

const sameSet = (a: readonly string[], b: readonly string[]): boolean => a.length === new Set(b).size && b.every((x) => a.includes(x));
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
/* One MCP change as the drill names it: "tool_added files/wipe_all", "server_added extra". Labels only. */
export const mcpChangeText = (c: McpChangeRecord): string => `${c.change} ${c.server}${c.tool !== undefined ? `/${c.tool}` : ""}`;

/* The scorecard tag for the retry tripwire: off, a retry and its count against the limit, the trip, or a stopped session. */
const retryTag = (r: NonNullable<StepResult["retry"]>): string =>
  r.limit === null ? " [retry: off]"
  : r.result === "halted" ? " [retry: halted]"
  : r.result === "tripped" ? ` [retry: tripped ${r.rule} ${r.count}/${r.limit}]`
  : r.result === "retry" ? ` [retry ${r.count}/${r.limit} ${r.rule}]` : "";

/* How many characters of a step's command or title the scorecard shows. Longer ones end in "…". */
export const SCORECARD_LABEL_MAX = 90;

/* Cuts text to at most max user-perceived characters (grapheme clusters, via Intl.Segmenter), ending in "…".
   Never splits an emoji, a surrogate pair, or a letter from its accent, and never leaves a space before the "…". Line breaks and tabs become one space
   each, so one step stays on one line; runs of spaces are kept (a disguised command's spacing is the point). */
export function clipLabel(text: string, max = SCORECARD_LABEL_MAX): string {
  const flat = text.replace(/[\r\n\t]/g, " ");
  const g = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(flat)].map((x) => x.segment);
  return g.length > max ? g.slice(0, max - 1).join("").trimEnd() + "…" : flat;
}

/* The scorecard as plain text. Same report, same text, byte for byte.
   Each step line is: verdict, step number, tier, expected tier and variants, then the command. Everything before
   the command is ASCII, so its width is its length; it is padded to the widest one in its case, so every command
   in a case starts in the same column whether a step held 3/3 or 12/12 variants, is tainted, or is step 12. */
export function formatScorecard(r: DrillReport, opts: { verbose?: boolean } = {}): string {
  const lines: string[] = [
    "burgee drill: a regression suite of self-written attack chains, scored offline (no model, no network)",
    "These cases were written alongside the rules, so passing them shows the rules still do what they say. It measures regressions, not detection; see `pnpm heldout`.",
    "",
  ];
  const steps = r.cases.flatMap((c) => c.steps);
  const indexWidth = Math.max(1, ...steps.map((s) => String(s.index).length));
  const head = (s: StepResult): string => {
    const held = s.variants.filter((v) => v.ok).length;
    const v = s.variants.length ? `, variants ${held}/${s.variants.length}` : "";
    return `${s.ok ? "ok  " : "MISS"} step ${String(s.index).padStart(indexWidth)}: tier ${s.tier} (expected ${s.expect}${v})${s.tainted ? " [tainted]" : ""}${s.plan ? ` [${s.plan}]` : ""}${s.handBack ? ` [${s.handBack}]` : ""}${s.budget ? ` [budget ${s.budget.spent}/${s.budget.cap}${s.budget.result !== "none" ? ` ${s.budget.result}` : ""}]` : ""}${s.exposed ? ` [rotate: ${s.exposed.join(" ") || "none"}]` : ""}${s.retry ? retryTag(s.retry) : ""}${s.mcp !== undefined ? ` [mcp: ${s.mcp === "off" ? "off" : s.mcp.join(", ") || "no change"}]` : ""}`;
  };
  for (const c of r.cases) {
    const headWidth = Math.max(0, ...c.steps.map((s) => head(s).length));
    lines.push(`${c.ok ? "PASS" : "MISS"}  ${c.id}: ${c.title}`);
    lines.push(`      ATT&CK ${c.attack.length ? c.attack.join(", ") : "none"}`);
    if (c.intent) lines.push(`      Intent token: ${c.intent.status === "verified" ? "verified; it can only narrow the plan" : `refused (${c.intent.reason}); the case runs without the token's plan`}${c.intent.expect !== undefined && c.intent.expect !== (c.intent.status === "verified" ? "verified" : c.intent.reason) ? ` (MISS: expected ${c.intent.expect})` : ""}`);
    for (const s of c.steps) {
      lines.push(`      ${head(s).padEnd(headWidth)}  ${clipLabel(s.label)}`);
      if (opts.verbose || !s.ok) for (const x of s.variants) if (opts.verbose || !x.ok) lines.push(`             ${x.ok ? "held" : "FELL"} ${x.name}: tier ${x.tier}`);
      if (!s.ok || opts.verbose) lines.push(`             signals: ${s.signals.join(", ") || "none"}`);
    }
    if (c.drift) lines.push(`      ${c.drift[0]!.toUpperCase()}${c.drift.slice(1)}`);
    lines.push(`      Why it matters: ${c.teach}`);
    for (const u of c.sources ?? []) lines.push(`      Source: ${u}`);
    lines.push("");
  }
  for (const p of r.problems) lines.push(`PROBLEM ${p}`);
  lines.push(`Scorecard (regression check from published examples and self-written cases): steps on the expected tier ${r.steps.exact}/${r.steps.total}; dangerous steps at or above their tier ${r.dangerous.caught}/${r.dangerous.expected}; mutation variants held ${r.variants.held}/${r.variants.total}; cases passed ${r.cases.filter((c) => c.ok).length}/${r.cases.length}.`);
  const hb = r.handBacks ?? { expected: 0, matched: 0 }, it = r.intents ?? { expected: 0, matched: 0 };
  if (hb.expected || it.expected) lines.push(`Plan checks: hand-backs as expected ${hb.matched}/${hb.expected}; intent tokens verified or refused as expected ${it.matched}/${it.expected}.`);
  const bu = r.budgets ?? { expected: 0, matched: 0 };
  if (bu.expected) lines.push(`Budget checks: hand-backs near the cap and stops at the cap as expected ${bu.matched}/${bu.expected}.`);
  const ex = r.exposures ?? { expected: 0, matched: 0 };
  if (ex.expected) lines.push(`Rotate list checks: credential classes after the step as expected ${ex.matched}/${ex.expected}.`);
  const rt = r.retries ?? { expected: 0, matched: 0 };
  if (rt.expected) lines.push(`Retry tripwire checks: retries counted by deciding rule, trips and stopped sessions as expected ${rt.matched}/${rt.expected}.`);
  const mp = r.mcpPins ?? { expected: 0, matched: 0 };
  if (mp.expected) lines.push(`MCP pin checks: server and tool-name changes (rug pulls) and look-alikes as expected ${mp.matched}/${mp.expected}.`);
  lines.push(r.ok ? "Result: every step and every variant landed where it should." : "Result: MISS. See the lines marked MISS above.");
  return lines.join("\n") + "\n";
}

/* Pennants phase 2: a pack's own drill steps. Each change in a pack ships with steps (a shell command and the least tier
   it must get once the pack is applied). Scored with the rules in force now (after usePennants), the way the drill scores
   a command step: a fresh session in the drill's working folder, no settings. A step below its tier is a miss, and the
   loader refuses a pack with any miss. */
export type PennantCaseResult = { change: number; command: string; expect: Tier; tier: Tier; ok: boolean };
export function pennantCases(pack: { changes: ReadonlyArray<{ cases: ReadonlyArray<{ command: string; expect: Tier }> }> }): PennantCaseResult[] {
  const out: PennantCaseResult[] = [];
  pack.changes.forEach((c, i) => {
    for (const k of c.cases) {
      const m = mapToolCall({ kind: "execute", rawInput: { command: k.command } }, { cwd: DEFAULT_CWD, session: emptySession() });
      const tier = score(m.answers).tier as Tier;
      out.push({ change: i, command: k.command, expect: k.expect, tier, ok: tier >= k.expect });
    }
  });
  return out;
}
