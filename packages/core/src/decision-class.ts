/* Action class and deciding rule for one decision (1.0 item 9). Pure and deterministic: the same decision, reason, and
   signals always give the same class and rule ID. These are labels on the record, never inputs to the decision.

   Action class, burgee's own conformance mapping (self-assessed) to the five classes in the AARM paper
   (arXiv 2602.09433v1, R3):
     - forbidden: refused by a rule that holds in every context (a tier 3 signal, full-access mode, burgee's own files
       changed, an unreadable request, an internal error, a budget state file burgee cannot use)
     - context_deny: refused because of what came before in this session (the budget, the delete or retry tripwire, a halted
       session, plan drift, nobody to answer, or a tier 3 step that is tier 3 only because the session saw a secret)
     - context_allow: runs, in this context (tier 1, or tier 1 through a scope or plan)
     - step_up: sent to a person for a yes or no
     - defer: held until missing context arrives (not produced yet; reserved so the closed set does not change later)

   Rule ID: a stable, closed-vocabulary label for the rule that decided. "signal.<name>" when the tier decided (the
   signal with the highest tier on its own, ties broken by name), "policy.<reason>" when a policy rule decided. */
import type { Decision, Reason } from "./policy.js";
import type { Signal } from "./mapping.js";
import { tierOf } from "./table.js";

export type ActionClass = "forbidden" | "context_deny" | "context_allow" | "step_up" | "defer";
export const ACTION_CLASSES: readonly ActionClass[] = ["forbidden", "context_deny", "context_allow", "step_up", "defer"];

const CONTEXT_DENY: ReadonlySet<Reason> = new Set<Reason>(["budget_exhausted", "no_person", "delete_tripwire", "session_halted", "drift_exhausted", "retry_tripwire"]);
/* Signals that exist only because of what came before in the session. */
const CONTEXT_SIGNALS: ReadonlySet<Signal> = new Set<Signal>(["secret_then_egress"]);
const TIER_REASONS: ReadonlySet<Reason> = new Set<Reason>(["tier_1", "tier_2", "tier_3"]);

/* The signal that set the tier: highest tier on its own, then the name, so the answer never depends on list order. */
export function decidingSignal(signals: readonly Signal[]): Signal | undefined {
  let best: Signal | undefined;
  let bestTier = 0;
  for (const s of signals) {
    const t = tierOf(s);
    if (t > bestTier || (t === bestTier && best !== undefined && s < best)) { best = s; bestTier = t; }
  }
  return best;
}

export function actionClass(decision: Decision, reason: Reason, signals: readonly Signal[] = []): ActionClass {
  if (decision === "forward") return "step_up";
  if (decision === "allow") return "context_allow";
  if (CONTEXT_DENY.has(reason)) return "context_deny";
  if (reason === "tier_3") {
    const top = signals.filter((s) => tierOf(s) === 3);
    if (top.length > 0 && top.every((s) => CONTEXT_SIGNALS.has(s))) return "context_deny";
  }
  return "forbidden";
}

export function decidingRule(reason: Reason, signals: readonly Signal[] = []): string {
  if (!TIER_REASONS.has(reason)) return `policy.${reason}`;
  const s = decidingSignal(signals);
  return s ? `signal.${s}` : `policy.${reason}`;
}
