/* The gate's decision for one pending action. Pure and deterministic.
   Tier 1 runs (allow), tier 2 goes to a person (forward), tier 3 never runs (deny).
   The budget can only turn an allow or forward into a deny, never the other way. */
import { fits, costOf, type BudgetConfig, type BudgetState } from "./budget.js";

export type Decision = "allow" | "forward" | "deny";
/* Fixed reason codes. Telemetry records these as error.type on a deny. */
export type Reason = "tier_1" | "tier_2" | "tier_3" | "budget_exhausted" | "no_person" | "malformed_request" | "no_option";

export type PolicyConfig = {
  budget: BudgetConfig;
  /* What to do with tier 2 when nobody can answer (for example in CI): "deny" (default) or "forward". */
  whenNoPerson: "deny" | "forward";
};

export function decide(tier: 1 | 2 | 3, state: BudgetState, cfg: PolicyConfig, personAvailable = true): { decision: Decision; reason: Reason; cost: number } {
  const cost = costOf(tier, cfg.budget);
  if (tier === 3) return { decision: "deny", reason: "tier_3", cost: 0 };
  if (!fits(state, tier, cfg.budget)) return { decision: "deny", reason: "budget_exhausted", cost };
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
};
