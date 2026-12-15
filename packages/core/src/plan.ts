/* The declared plan: just-in-time, task-scoped permission. Pure and deterministic: no I/O, no clock, no model.

   Someone (or a translation step outside burgee, which may use a model) turns one request into a short list of
   allowed actions, with an optional expiry. burgee never sees the request and never guesses what was meant. It only
   checks each tool call against the list, which is set membership:
     - inside the plan:  a tier 2 step whose every signal a scope could cover may drop to tier 1 (the same rule as
                         declared scopes; the strict preset and a session tainted by injected instructions ignore it)
     - outside the plan: never lowers a tier; a tier 1 step becomes tier 2 (a person decides) unless the plan says
                         "note", and the call is marked with the fixed code outside_plan
     - plan expired:     nothing gets the inside-plan drop; every call is treated as outside the plan, with the fixed
                         code plan_expired
     - tier 3 never moves, inside or outside the plan
   The caller passes the clock in (now, in milliseconds since 1970) and the matchers for paths, branches, and hosts
   (the proxy uses the same symbolic-link-aware checks as scopes), so this file keeps zero dependencies.

   A plan may carry a bound: the plan a verified, signed intent token carries (the proxy verifies it, outside this
   file). The bound can only narrow: a call is in plan only when the plan and the bound both cover it, and a plan made
   only from a token (narrowOnly) never lowers a tier. Actions the token marks return_to_user_actions hand the call
   back to a person even inside the plan.

   Hand back on drift (handBack below): with a plan, a call outside it (or past its expiry) pauses and goes back to a
   person with a plain summary, planned versus actual; after maxDrift such calls the session is stopped, like the
   blast-radius budget running out.

   This checks drift from a declared plan, not intent. Whether the plan matches what the person wanted is decided
   before burgee runs, by whoever wrote or approved the plan. */
import { parse } from "./shell.js";
import type { Signal } from "./mapping.js";

export type PlanAction = {
  /* Tool kinds this action covers (read, edit, delete, move, search, fetch, ...). An execute call needs commands. */
  kinds?: readonly string[];
  /* Command prefixes, matched word by word ("rm -rf" covers "rm -rf build", not "rm -rfv build" or "rmdir"). */
  commands?: readonly string[];
  /* Path globs relative to the repo that every path the call touches must be inside. */
  paths?: readonly string[];
  /* Branch globs every branch the call pushes to must match. */
  branches?: readonly string[];
  /* Hosts (exact names) every host the call reaches must be. */
  hosts?: readonly string[];
};

export type Plan = {
  actions: readonly PlanAction[];
  /* When the plan stops counting, in milliseconds since 1970 (UTC). Unset: no expiry. */
  expiresAt?: number;
  /* What happens to a tier 1 step outside the plan: "ask" (default) sends it to a person; "note" only marks it. */
  outside?: "ask" | "note";
  /* A plan that came only from a signed intent token: it can only narrow, so an in-plan call never drops a tier. */
  narrowOnly?: boolean;
  /* Tool kinds or command prefixes that hand a call back to a person even inside the plan (the intent token's
     return_to_user_actions). A kind matches the call's kind; anything else is a command prefix, matched word by word. */
  stepUp?: readonly string[];
  /* The upper bound from a verified intent token: a call is in plan only when this plan and the bound both cover it.
     Either one's expiry ends the plan. */
  bound?: Plan;
};

/* Fixed codes. Telemetry records these, never the command or a path. */
export type PlanCode = "in_plan" | "outside_plan" | "plan_expired";

/* What the caller could name about one call. targets undefined: the gate could not name everything it touches. */
export type PlanCall = {
  kind: string;
  command?: string;
  targets?: { paths: readonly string[]; branches: readonly string[]; hosts: readonly string[] };
};

export type PlanMatchers = {
  path: (path: string, globs: readonly string[]) => boolean;
  branch: (branch: string, globs: readonly string[]) => boolean;
  host: (host: string, hosts: readonly string[]) => boolean;
};

/* Kinds that touch nothing outside the agent: never marked, never counted. */
const NEUTRAL_KINDS: ReadonlySet<string> = new Set(["think"]);

export const planExpired = (plan: Plan, now: number): boolean => plan.expiresAt !== undefined && !(now < plan.expiresAt);

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);

/* The argv of every segment of a plain command line, or undefined when the line has anything burgee will not vouch for
   by prefix: $(...), backticks, <(...), here-documents, assignments, or a word a shell would expand. */
export function plainArgv(line: string): string[][] | undefined {
  const p = parse(line);
  if (p.substitutions.length || p.processSubs.length || !p.segments.length) return undefined;
  const out: string[][] = [];
  for (const seg of p.segments) {
    if (seg.heredoc !== undefined || seg.assigns.length || !seg.argv.length) return undefined;
    if (seg.argv.some((a, i) => !seg.literal[i] && /[$`*?[\]{}~]/.test(a))) return undefined;
    out.push(seg.argv);
  }
  return out;
}

const startsWith = (argv: readonly string[], prefix: readonly string[]) => prefix.length > 0 && prefix.length <= argv.length && prefix.every((w, i) => argv[i] === w);

function entryCovers(a: PlanAction, call: PlanCall, m: PlanMatchers): boolean {
  const t = call.targets;
  if (call.kind === "execute") {
    if (!a.commands?.length || call.command === undefined) return false;
    const segs = plainArgv(call.command);
    if (!segs) return false;
    const prefixes = a.commands.map(words);
    if (!segs.every((argv) => prefixes.some((p) => startsWith(argv, p)))) return false;
    /* A command whose targets the gate cannot name is covered only by a command-only action (no paths, branches, hosts). */
    if (!t) return !a.paths?.length && !a.branches?.length && !a.hosts?.length;
  } else {
    if (a.commands?.length && !a.kinds?.length) return false;
    if (a.kinds?.length && !a.kinds.includes(call.kind)) return false;
    if (!t) return false;
  }
  return t.paths.every((p) => m.path(p, a.paths ?? []))
    && t.branches.every((b) => m.branch(b, a.branches ?? []))
    && t.hosts.every((h) => m.host(h, a.hosts ?? []));
}

/* Is one call inside the plan? Returns the code and, when inside, the index of the first action that covers it.
   undefined for a call that touches nothing (think). Fail closed: a call the gate cannot name is outside. */
export function matchPlan(plan: Plan, call: PlanCall, m: PlanMatchers, now: number): { code: PlanCode; action?: number; stepUp?: boolean } | undefined {
  if (NEUTRAL_KINDS.has(call.kind)) return undefined;
  if (planExpired(plan, now) || (plan.bound !== undefined && planExpired(plan.bound, now))) return { code: "plan_expired" };
  const i = plan.actions.findIndex((a) => entryCovers(a, call, m));
  if (i < 0) return { code: "outside_plan" };
  /* The bound narrows: outside it is outside the plan, whatever the plan itself says. */
  if (plan.bound !== undefined && !plan.bound.actions.some((a) => entryCovers(a, call, m))) return { code: "outside_plan" };
  const stepUp = stepUpMatches([...(plan.stepUp ?? []), ...(plan.bound?.stepUp ?? [])], call);
  return { code: "in_plan", action: i, ...(stepUp ? { stepUp: true } : {}) };
}

/* burgee.json's plan narrowed by a verified intent token's plan (the bound). Either may be absent. */
export function narrowPlan(local: Plan | undefined, token: Plan | undefined): Plan | undefined {
  if (!token) return local;
  if (!local) return token;
  return { ...local, bound: token };
}

/* Does a step-up entry name this call? A tool kind matches its kind. A command prefix matches when any segment of a
   plain command line starts with it; a line burgee cannot read as plain words matches every prefix (fail closed). */
export function stepUpMatches(entries: readonly string[], call: PlanCall): boolean {
  if (!entries.length) return false;
  if (entries.includes(call.kind)) return true;
  if (call.kind !== "execute" || call.command === undefined) return false;
  const prefixes = entries.map(words).filter((p) => p.length > 0);
  if (!prefixes.length) return false;
  const segs = plainArgv(call.command);
  if (!segs) return true;
  return segs.some((argv) => prefixes.some((p) => startsWith(argv, p)));
}

/* Signals a declared scope or the inside-plan drop may cover. Any other signal (unknown command, title mismatch,
   privileged, publish, runs later, agent script, ...) keeps the step at tier 2: the gate cannot vouch for what it touches.
   relaxed also covers rewriting history on a throwaway branch and an HTTP request that changes something. */
export const SCOPABLE_STANDARD: ReadonlySet<Signal> = new Set<Signal>([
  "read_only", "routine_command", "workspace_edit", "delete_in_workspace", "network", "upload", "shared_remote",
  /* 1.1: a declared private registry host (scopes.hosts) can cover a step that switches to it. */
  "update_source",
]);
export const SCOPABLE_RELAXED: ReadonlySet<Signal> = new Set<Signal>([...SCOPABLE_STANDARD, "history_rewrite", "remote_change"]);

/* The plan's effect on one tier. raised: a tier 1 step went to tier 2 because it is outside (or past) the plan. */
export function applyPlan(
  tier: 1 | 2 | 3,
  code: PlanCode | undefined,
  signals: readonly Signal[],
  opts: { preset: "strict" | "standard" | "relaxed"; tainted?: boolean; outside?: "ask" | "note"; narrowOnly?: boolean; stepUp?: boolean },
): { tier: 1 | 2 | 3; lowered: boolean; raised: boolean } {
  const same = { tier, lowered: false, raised: false };
  if (tier === 3 || code === undefined) return same;
  if (code === "in_plan") {
    /* A step-up action inside the plan goes to a person (never lowered); a token-only plan never lowers. */
    if (opts.stepUp) return tier === 1 ? { tier: 2, lowered: false, raised: true } : same;
    if (tier !== 2 || opts.preset === "strict" || opts.tainted || opts.narrowOnly) return same;
    const allowed = opts.preset === "relaxed" ? SCOPABLE_RELAXED : SCOPABLE_STANDARD;
    if (!signals.length || !signals.every((s) => allowed.has(s))) return same;
    return { tier: 1, lowered: true, raised: false };
  }
  if (tier === 1 && (opts.outside ?? "ask") === "ask") return { tier: 2, lowered: false, raised: true };
  return same;
}

/* Planned versus actual for one session. Counts and fixed codes only. */
export type DriftSummary = {
  /* Actions the plan declared, and how many of them at least one call used. */
  planned: number;
  used: number;
  /* Calls the plan was checked against (think steps are not counted). */
  calls: number;
  inPlan: number;
  outsidePlan: number;
  planExpired: number;
  /* Calls outside the plan by tool kind, a fixed set of words (calls after the plan expired are counted in planExpired only). */
  outsideByKind: Readonly<Record<string, number>>;
};

export type DriftState = { calls: number; inPlan: number; outsidePlan: number; planExpired: number; used: readonly number[]; outsideByKind: Readonly<Record<string, number>> };
export const emptyDrift = (): DriftState => ({ calls: 0, inPlan: 0, outsidePlan: 0, planExpired: 0, used: [], outsideByKind: {} });

const KIND_LABEL = /^[a-z_]{1,32}$/;

/* Adds one call. Returns a new state; nothing is mutated. */
export function noteDrift(s: DriftState, r: { code: PlanCode; action?: number; kind: string }): DriftState {
  const kind = KIND_LABEL.test(r.kind) ? r.kind : "other";
  const out = r.code !== "outside_plan" ? s.outsideByKind : { ...s.outsideByKind, [kind]: (s.outsideByKind[kind] ?? 0) + 1 };
  const used = r.code === "in_plan" && r.action !== undefined && !s.used.includes(r.action) ? [...s.used, r.action].sort((a, b) => a - b) : s.used;
  return {
    calls: s.calls + 1,
    inPlan: s.inPlan + (r.code === "in_plan" ? 1 : 0),
    outsidePlan: s.outsidePlan + (r.code === "outside_plan" ? 1 : 0),
    planExpired: s.planExpired + (r.code === "plan_expired" ? 1 : 0),
    used,
    outsideByKind: out,
  };
}

export const driftSummary = (plan: Plan, s: DriftState): DriftSummary => ({
  planned: plan.actions.length, used: s.used.length, calls: s.calls, inPlan: s.inPlan, outsidePlan: s.outsidePlan, planExpired: s.planExpired,
  outsideByKind: { ...s.outsideByKind },
});

/* One plain line: "plan drift: 2 of 3 planned actions used; 7 calls: 5 in plan, 2 outside_plan (execute 1, read 1), 0 plan_expired". */
export function formatDrift(d: DriftSummary): string {
  const kinds = Object.keys(d.outsideByKind).sort().map((k) => `${k} ${d.outsideByKind[k]}`).join(", ");
  return `plan drift: ${d.used} of ${d.planned} planned actions used; ${d.calls} calls: ${d.inPlan} in plan, ${d.outsidePlan} outside_plan${kinds ? ` (${kinds})` : ""}, ${d.planExpired} plan_expired`;
}

/* ---- Hand back to the person on drift (return_to_user). Pure: the caller keeps the count. ---- */

/* On by default when a plan is present (off when the plan says outside: "note"). maxDrift: how many calls outside the
   plan (or past its expiry) a session may make; the next one stops the session. */
export type HandBackConfig = { maxDrift: number };
export const DEFAULT_MAX_DRIFT = 3;

/* What the gate does with one call, given the plan's code and how many drifted calls the session has made, this one
   included:
     - "none":           in plan, or a tier 3 step (refused anyway; it still counts as drift)
     - "return_to_user": pause and hand the call back to a person with a plain summary, planned versus actual
     - "exhausted":      too much drift: refuse this call and stop the session (like the blast-radius budget) */
export type HandBack = "none" | "return_to_user" | "exhausted";
export function handBack(code: PlanCode | undefined, opts: { stepUp?: boolean; drift: number; tier: 1 | 2 | 3; config?: HandBackConfig }): HandBack {
  if (!opts.config || code === undefined) return "none";
  if (code === "in_plan") return opts.stepUp && opts.tier !== 3 ? "return_to_user" : "none";
  if (opts.drift > opts.config.maxDrift) return "exhausted";
  return opts.tier === 3 ? "none" : "return_to_user";
}

/* Calls a session made outside the plan or past its expiry. */
export const driftCount = (s: DriftState): number => s.outsidePlan + s.planExpired;

/* The hand-back summary in plain words: planned versus actual, the tier, and the reasons. Fixed codes and counts only,
   never the command, a path, or a host, so it is safe to show and to record. */
export function formatHandBack(h: { code: PlanCode; stepUp?: boolean; planned: number; used: number; kind: string; tier: 1 | 2 | 3; signals: readonly Signal[]; drift: number; maxDrift: number }): string {
  const kind = KIND_LABEL.test(h.kind) ? h.kind : "other";
  const why = h.stepUp ? "Inside the plan, but the plan marks this action to come back to you (return_to_user)."
    : h.code === "plan_expired" ? "The declared plan for this task has expired (plan_expired). Handed back to you."
    : "Outside the plan: no action in the declared plan for this task covers it (outside_plan). Handed back to you.";
  const signals = h.signals.length ? h.signals.join(", ") : "none";
  const left = h.stepUp ? "" : ` Drift so far: ${h.drift} of ${h.maxDrift}; burgee stops the session after ${h.maxDrift}.`;
  return `${why} Planned: ${h.planned} action${h.planned === 1 ? "" : "s"}, ${h.used} used so far. Actual: ${kind}, tier ${h.tier}, signals ${signals}.${left}`;
}
