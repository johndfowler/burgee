/* The gate's decision for one pending action. Pure and deterministic.
   Tier 1 runs (allow), tier 2 goes to a person (forward), tier 3 is refused when fx asks (deny).
   The budget and the delete tripwire can only turn an allow or forward into a deny, never the other way. */
import { budgetHandBack, fits, costOf, type BudgetConfig, type BudgetState } from "./budget.js";
import type { Signal } from "./mapping.js";

export type Decision = "allow" | "forward" | "deny";
/* Fixed reason codes. Telemetry records these as error.type on a deny. */
export type Reason = "tier_1" | "tier_2" | "tier_3" | "budget_exhausted" | "no_person" | "malformed_request" | "no_option"
  | "delete_tripwire" | "session_halted" | "full_access_mode" | "outside_plan" | "plan_expired" | "self_changed"
  | "internal_error" | "return_to_user" | "drift_exhausted" | "budget_hand_back";

export type PolicyConfig = {
  budget: BudgetConfig;
  /* What to do with tier 2 when nobody can answer (for example in CI): "deny" (default) or "forward". */
  whenNoPerson: "deny" | "forward";
  /* How many deletes in a row a session may run before every further delete is refused. null turns it off. */
  deletesInARow?: number | null;
};

const DELETES: readonly Signal[] = ["delete_in_workspace", "delete_outside_workspace", "deletes_undo"];
export const isDelete = (signals: readonly Signal[]): boolean => signals.some((s) => DELETES.includes(s));

/* The tripwire: after `limit` deletes in a row, the next delete is refused. Counts, never time. */
export function tripped(deletesInARow: number, signals: readonly Signal[], limit: number | null | undefined): boolean {
  return limit !== null && limit !== undefined && isDelete(signals) && deletesInARow >= limit;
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
  internal_error: "Internal error: refused (fail closed). burgee could not score this action, so it refused it; later actions are still scored.",
};
