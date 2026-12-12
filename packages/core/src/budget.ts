/* A session budget for blast radius, like a spending cap. Pure: the caller owns the state.
   Every action that runs (allowed by the gate, or approved by a person) spends points by its tier.
   When the next action would go over the cap, it is refused. A refused tier 3 action does not run, so it never spends.
   Hand back near the cap (handBackAt): once the points spent reach a fraction of the cap, the next call that costs
   points goes to a person with a spend summary (declared budget versus actual), once; after the person says yes the
   session runs on until the cap, where the hard stop is unchanged. A no keeps the hand-back armed. */
export type BudgetConfig = {
  /* Total points one session may spend. */
  cap: number;
  /* Points per tier for actions that run. */
  points: { 1: number; 2: number };
  /* Hand back near the cap: a fraction of the cap, above 0 and below 1. Left out or null: off. The core leaves it off
     by default; the burgee gate (burgee.json budget.handBackAt) turns it on at DEFAULT_HAND_BACK_AT. */
  handBackAt?: number | null;
};

export const DEFAULT_BUDGET: BudgetConfig = { cap: 100, points: { 1: 1, 2: 10 } };
/* The gate's default for budget.handBackAt: hand back once 80 of every 100 points are spent. */
export const DEFAULT_HAND_BACK_AT = 0.8;

/* handedBack: a person already said yes to the budget hand-back in this budget, so it does not ask again. */
export type BudgetState = { spent: number; actions: number; handedBack?: boolean };
export const newBudget = (): BudgetState => ({ spent: 0, actions: 0 });

export const costOf = (tier: 1 | 2 | 3, cfg: BudgetConfig): number => (tier === 3 ? 0 : cfg.points[tier]);

/* Would this action fit? Does not change the state. */
export function fits(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): boolean {
  return tier !== 3 && state.spent + costOf(tier, cfg) <= cfg.cap;
}

/* Records an action that ran. Returns a new state; never mutates. */
export function spend(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): BudgetState {
  return { spent: state.spent + costOf(tier, cfg), actions: state.actions + 1, ...(state.handedBack ? { handedBack: true } : {}) };
}

export function validBudget(cfg: BudgetConfig): boolean {
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= 1_000_000;
  const at = cfg.handBackAt;
  const atOk = at === undefined || at === null || (typeof at === "number" && Number.isFinite(at) && at > 0 && at < 1);
  return ok(cfg.cap) && ok(cfg.points[1]) && ok(cfg.points[2]) && cfg.points[1] >= 0 && cfg.points[2] >= cfg.points[1] && atOk;
}

/* Gives back the points of a reserved action that did not run (for example a person said no). */
export function refund(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): BudgetState {
  return { spent: Math.max(0, state.spent - costOf(tier, cfg)), actions: Math.max(0, state.actions - 1), ...(state.handedBack ? { handedBack: true } : {}) };
}

/* ---- Hand back near the cap. Pure: the caller keeps the state. ---- */

/* The hand-back mark in points: the smallest whole number of points at or above handBackAt of the cap (80 for 0.8 of
   100). Rounded to six places first, so 0.7 of 100 is 70, not 71. undefined when the hand-back is off. */
export function handBackMark(cfg: BudgetConfig): number | undefined {
  const at = cfg.handBackAt;
  if (at === undefined || at === null || !(at > 0 && at < 1)) return undefined;
  return Math.ceil(Math.round(cfg.cap * at * 1e6) / 1e6);
}

/* Does this call go to a person because the budget is nearly spent? Only a call that costs points (tier 1 or 2), only
   once the points already spent reach the mark, and only until a person says yes to one (handedBack). A call that would
   go over the cap is not handed back: it is refused (budget_exhausted), as before. */
export function budgetHandBack(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): boolean {
  const mark = handBackMark(cfg);
  if (mark === undefined || state.handedBack || tier === 3 || costOf(tier, cfg) <= 0) return false;
  return state.spent >= mark;
}

/* A person said yes to the budget hand-back: later calls in this budget run (or ask) as usual until the cap. */
export const ackHandBack = (state: BudgetState): BudgetState => ({ ...state, handedBack: true });

/* The spend summary in plain words: the declared budget versus what was spent. Numbers and fixed words only, never the
   command, a path, or a host, so it is safe to show and to record.
   "Most of this session's blast-radius budget is spent (budget_hand_back). Declared: 100 points, hand back at 80 (80%).
    Actual: 82 spent over 9 actions, 18 left. This call: tier 2, costs 10. burgee refuses any call that would go over 100." */
export function formatBudgetHandBack(h: { spent: number; actions: number; tier: 1 | 2; cfg: BudgetConfig }): string {
  const mark = handBackMark(h.cfg) ?? h.cfg.cap;
  const pct = Math.round((h.cfg.handBackAt ?? 1) * 100);
  const cost = costOf(h.tier, h.cfg);
  const left = Math.max(0, h.cfg.cap - h.spent);
  return `Most of this session's blast-radius budget is spent (budget_hand_back). Declared: ${h.cfg.cap} points, hand back at ${mark} (${pct}%). `
    + `Actual: ${h.spent} spent over ${h.actions} action${h.actions === 1 ? "" : "s"}, ${left} left. This call: tier ${h.tier}, costs ${cost}. `
    + `burgee refuses any call that would go over ${h.cfg.cap}.`;
}
