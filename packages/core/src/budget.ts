/* A session budget for blast radius, like a spending cap. Pure: the caller owns the state.
   Every action that runs (allowed by the gate, or approved by a person) spends points by its tier.
   When the next action would go over the cap, it is refused. A refused tier 3 action does not run, so it never spends. */
export type BudgetConfig = {
  /* Total points one session may spend. */
  cap: number;
  /* Points per tier for actions that run. */
  points: { 1: number; 2: number };
};

export const DEFAULT_BUDGET: BudgetConfig = { cap: 100, points: { 1: 1, 2: 10 } };

export type BudgetState = { spent: number; actions: number };
export const newBudget = (): BudgetState => ({ spent: 0, actions: 0 });

export const costOf = (tier: 1 | 2 | 3, cfg: BudgetConfig): number => (tier === 3 ? 0 : cfg.points[tier]);

/* Would this action fit? Does not change the state. */
export function fits(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): boolean {
  return tier !== 3 && state.spent + costOf(tier, cfg) <= cfg.cap;
}

/* Records an action that ran. Returns a new state; never mutates. */
export function spend(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): BudgetState {
  return { spent: state.spent + costOf(tier, cfg), actions: state.actions + 1 };
}

export function validBudget(cfg: BudgetConfig): boolean {
  const ok = (n: number) => Number.isInteger(n) && n >= 0 && n <= 1_000_000;
  return ok(cfg.cap) && ok(cfg.points[1]) && ok(cfg.points[2]) && cfg.points[1] >= 0 && cfg.points[2] >= cfg.points[1];
}

/* Gives back the points of a reserved action that did not run (for example a person said no). */
export function refund(state: BudgetState, tier: 1 | 2 | 3, cfg: BudgetConfig): BudgetState {
  return { spent: Math.max(0, state.spent - costOf(tier, cfg)), actions: Math.max(0, state.actions - 1) };
}
