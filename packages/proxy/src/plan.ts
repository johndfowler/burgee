/* The gate's side of the declared plan: turns a tool call into what the core's matchPlan needs, with the same
   target reading and symbolic-link-aware path checks as declared scopes. The rules themselves live in the core
   (packages/core/src/plan.ts): set membership, pure, the clock passed in. */
import { applyPlan, matchPlan, type Plan, type PlanCall, type PlanCode, type PlanMatchers, type Signal, type ToolCallFacts } from "./core/index.js";
import { branchInScope, hostInScope, pathInScope, targetsOf, type Preset, type Realpath } from "./scopes.js";

const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);

/* What the plan check reads from one call: its kind, its command line (execute), and every target the gate can name. */
export function planCallOf(facts: ToolCallFacts): PlanCall {
  const kind = str(facts.kind) ?? "unknown";
  const raw = (facts.rawInput ?? {}) as Record<string, unknown>;
  const command = kind === "execute" ? str(raw.command) ?? str(raw.cmd) ?? str(raw.script) : undefined;
  const targets = targetsOf(facts);
  return { kind, ...(command !== undefined ? { command } : {}), ...(targets ? { targets } : {}) };
}

export const planMatchers = (cwd: string | undefined, realpath?: Realpath): PlanMatchers => ({
  path: (p, globs) => pathInScope(p, globs, cwd, realpath),
  branch: (b, globs) => branchInScope(b, globs),
  host: (h, hosts) => hostInScope(h, hosts),
});

/* One call through the plan. code undefined: no plan, or a call that touches nothing (think). */
export function planStep(
  tier: 1 | 2 | 3,
  facts: ToolCallFacts,
  signals: readonly Signal[],
  opts: { plan?: Plan; preset: Preset; now: number; cwd?: string; realpath?: Realpath; tainted?: boolean },
): { tier: 1 | 2 | 3; code?: PlanCode; action?: number; stepUp?: boolean; lowered: boolean; raised: boolean } {
  if (!opts.plan) return { tier, lowered: false, raised: false };
  const m = matchPlan(opts.plan, planCallOf(facts), planMatchers(opts.cwd, opts.realpath), opts.now);
  if (!m) return { tier, lowered: false, raised: false };
  const r = applyPlan(tier, m.code, signals, { preset: opts.preset, tainted: opts.tainted, outside: opts.plan.outside, narrowOnly: opts.plan.narrowOnly, stepUp: m.stepUp });
  return { ...r, code: m.code, ...(m.action !== undefined ? { action: m.action } : {}), ...(m.stepUp ? { stepUp: true } : {}) };
}
