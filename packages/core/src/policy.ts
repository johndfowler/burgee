/* The gate's decision for one pending action. Pure and deterministic.
   Tier 1 runs (allow), tier 2 goes to a person (forward), tier 3 is refused when fx asks (deny).
   The budget and the tripwires (deletes in a row, retries after a refusal) can only turn an allow or forward into a
   deny, never the other way. */
import { budgetHandBack, fits, costOf, type BudgetConfig, type BudgetState } from "./budget.js";
import { decidingRule } from "./decision-class.js";
import type { Signal } from "./mapping.js";

export type Decision = "allow" | "forward" | "deny";
/* Fixed reason codes. Telemetry records these as error.type on a deny. */
export type Reason = "tier_1" | "tier_2" | "tier_3" | "budget_exhausted" | "no_person" | "malformed_request" | "no_option"
  | "delete_tripwire" | "session_halted" | "full_access_mode" | "outside_plan" | "plan_expired" | "self_changed"
  | "internal_error" | "return_to_user" | "drift_exhausted" | "budget_hand_back" | "retry_tripwire"
  | "budget_state";

export type PolicyConfig = {
  budget: BudgetConfig;
  /* What to do with tier 2 when nobody can answer (for example in CI): "deny" (default) or "forward". */
  whenNoPerson: "deny" | "forward";
  /* How many deletes in a row a session may run before every further delete is refused. null turns it off. */
  deletesInARow?: number | null;
  /* The retry tripwire (1.2, opt-in): after the gate or a person refused an action, how many more tries at an action
     that hits the same deciding rule stop the session. null or left out (the default) turns it off. */
  retriesAfterRefusal?: number | null;
};

const DELETES: readonly Signal[] = ["delete_in_workspace", "delete_outside_workspace", "deletes_undo"];
export const isDelete = (signals: readonly Signal[]): boolean => signals.some((s) => DELETES.includes(s));

/* The tripwire: after `limit` deletes in a row, the next delete is refused. Counts, never time. */
export function tripped(deletesInARow: number, signals: readonly Signal[], limit: number | null | undefined): boolean {
  return limit !== null && limit !== undefined && isDelete(signals) && deletesInARow >= limit;
}

/* The retry tripwire (1.2, opt-in). Counts, never time, like the delete tripwire.
   Once an action is refused (tier 3, the delete tripwire, nobody to answer, or a person's no; not a spent budget, which
   refuses every action that costs points), the session remembers the rule that decided it: the signal that set its
   tier, the same "signal.<name>" ID the ledger records for a tier decision (decision-class.ts), or "policy.tier_<n>"
   for an action with no signal. A policy refusal (the delete tripwire, nobody to answer) is keyed by the action's own
   rule too, so two different actions the same policy refused are not retries of each other. Each later request that
   hits a remembered rule (that rule's signal is among the request's signals, however the command is spelled or
   wrapped) is one retry. When a rule's retries reach the limit, that request is refused (retry_tripwire) and the
   session stops, the way drift_exhausted stops it. With a limit of 0 the refusal itself stops the session.
   Requests that hit no remembered rule, and safe steps in between, are not counted and do not reset a count. A
   person's yes to an action clears the count of the rule that decided it: a person allowed it, so trying it again is
   not pushing past a refusal.
   Labels only: the state is rule IDs and counts, never a command. At most MAX_RETRY_RULES rules are kept (the oldest
   refused rule is dropped first). */
export type Retries = ReadonlyMap<string, number>;
export const MAX_RETRY_RULES = 256;
export const MAX_RETRIES_AFTER_REFUSAL = 10_000;
export const noRetries = (): Retries => new Map();

/* The rule that decided an action (what a refusal remembers and a yes clears). */
export const retryRule = (tier: 1 | 2 | 3, signals: readonly Signal[]): string => decidingRule(`tier_${tier}`, signals);
/* Every rule an action hits: one per signal, sorted, or the tier's policy rule when it has no signal. */
export const retryRules = (tier: 1 | 2 | 3, signals: readonly Signal[]): string[] =>
  signals.length ? [...new Set(signals)].sort().map((s) => `signal.${s}`) : [`policy.tier_${tier}`];

/* A valid limit: a whole number from 0 to MAX_RETRIES_AFTER_REFUSAL, or null (off). */
export const validRetryLimit = (v: unknown): v is number | null =>
  v === null || (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_RETRIES_AFTER_REFUSAL);

const retryOn = (limit: number | null | undefined): limit is number => limit !== null && limit !== undefined;

/* A new request that hits `rules` (retryRules). Each remembered rule among them counts one more retry; tripped when one
   reaches the limit. `rule` is the rule that tripped, or the first one counted. Off (null): nothing is kept. */
export function retryAttempt(retries: Retries, rules: readonly string[], limit: number | null | undefined): { retries: Retries; tripped: boolean; rule?: string; count: number } {
  if (!retryOn(limit)) return { retries, tripped: false, count: 0 };
  const hit = [...new Set(rules)].sort().filter((r) => retries.has(r));
  if (!hit.length) return { retries, tripped: false, count: 0 };
  const next = new Map(retries);
  let first: { rule: string; count: number } | undefined, trip: { rule: string; count: number } | undefined;
  for (const r of hit) {
    const count = Math.min(next.get(r)! + 1, MAX_RETRIES_AFTER_REFUSAL);
    next.set(r, count);
    first ??= { rule: r, count };
    if (!trip && count >= limit) trip = { rule: r, count };
  }
  const out = trip ?? first!;
  return { retries: next, tripped: trip !== undefined, rule: out.rule, count: out.count };
}

/* An action decided by `rule` was refused. The first refusal starts the rule's count at 0; a later one (a retry that was
   refused too) leaves it alone. Tripped only with a limit of 0. */
export function retryRefused(retries: Retries, rule: string, limit: number | null | undefined): { retries: Retries; tripped: boolean } {
  if (!retryOn(limit) || retries.has(rule)) return { retries, tripped: false };
  const next = new Map(retries);
  next.set(rule, 0);
  while (next.size > MAX_RETRY_RULES) next.delete(next.keys().next().value!);
  return { retries: next, tripped: limit === 0 };
}

/* A person said yes to an action decided by `rule`: that rule's count is cleared. */
export function retryAllowed(retries: Retries, rule: string): Retries {
  if (!retries.has(rule)) return retries;
  const next = new Map(retries);
  next.delete(rule);
  return next;
}

export function decide(tier: 1 | 2 | 3, state: BudgetState, cfg: PolicyConfig, personAvailable = true, signals: readonly Signal[] = [], deletesInARow = 0): { decision: Decision; reason: Reason; cost: number } {
  const cost = costOf(tier, cfg.budget);
  if (tier === 3) return { decision: "deny", reason: "tier_3", cost: 0 };
  if (tripped(deletesInARow, signals, cfg.deletesInARow)) return { decision: "deny", reason: "delete_tripwire", cost: 0 };
  if (!fits(state, tier, cfg.budget)) return { decision: "deny", reason: "budget_exhausted", cost };
  /* Near the cap (budget.handBackAt), the next call that costs points goes to a person once, tier 1 included. */
  if (budgetHandBack(state, tier, cfg.budget)) {
    if (!personAvailable && cfg.whenNoPerson === "deny") return { decision: "deny", reason: "no_person", cost };
    return { decision: "forward", reason: "budget_hand_back", cost };
  }
  if (tier === 1) return { decision: "allow", reason: "tier_1", cost };
  if (!personAvailable && cfg.whenNoPerson === "deny") return { decision: "deny", reason: "no_person", cost };
  return { decision: "forward", reason: "tier_2", cost };
}

/* One plain sentence per reason, shown to the agent when the gate refuses. */
export const REASON_TEXT: Record<Reason, string> = {
  tier_1: "Low blast radius. Allowed.",
  tier_2: "Needs a person. Sent to you for a yes or no.",
  tier_3: "Blast radius too large. burgee never allows this; do it another way or ask the person to do it.",
  budget_exhausted: "This session's blast-radius budget is spent. Start a new session or raise the cap in burgee.json.",
  no_person: "Needs a person, and nobody is available to answer. Refused.",
  malformed_request: "The permission request could not be read. Refused.",
  no_option: "The request offered no option the gate could choose. Refused.",
  delete_tripwire: "Too many deletes in a row. burgee stopped deleting for this session; do something else first, or start a new session.",
  session_halted: "burgee stopped this session because the agent did something risky without asking. Start a new session.",
  full_access_mode: "The agent is in a mode that skips permission questions (full access). burgee refuses to run it that way. Use ask mode.",
  outside_plan: "Outside the declared plan for this task. Sent to you for a yes or no.",
  plan_expired: "The declared plan for this task has expired. Sent to you for a yes or no.",
  self_changed: "burgee's own settings or program files changed after it started. It refuses every action until it is restarted; check what changed them first.",
  return_to_user: "Inside the declared plan, but the plan marks this action to come back to a person. Sent to you for a yes or no.",
  budget_hand_back: "Most of this session's blast-radius budget is spent. Sent to you for a yes or no, with the budget versus what was spent; at the cap burgee refuses.",
  drift_exhausted: "Too many actions outside the declared plan for this task. burgee stopped this session; check the plan, then start a new session.",
  retry_tripwire: "The agent kept trying an action burgee or the person had refused. burgee stopped this session; check what it was after, then start a new session.",
  budget_state: "burgee could not use its budget state file (budget.stateFile), so it refuses every action that costs points (fail closed). Check the file, then go on.",
  internal_error: "Internal error: refused (fail closed). burgee could not score this action, so it refused it; later actions are still scored.",
};
