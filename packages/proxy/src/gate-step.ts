/* The policy dial after a step is scored, in one place: the declared scopes, then the declared plan. The gate (an asked
   step and an unasked one it audits), the drill, the scripted demo, the ATT&CK map, and the held-out check all run it.
   Scopes can only move a tier 2 step to tier 1, and are off while the session is tainted (and under strict, inside
   applyScopes). The plan can lower a tier 2 step inside it, or send a tier 1 step outside it back to a person. Tier 3
   never moves. Deterministic: no model, no network; the clock is passed in. */
import type { DrillDial, Plan, Signal, ToolCallFacts } from "./core/index.js";
import { planStep } from "./plan.js";
import { applyScopes, targetsOf, type Preset, type Realpath, type Scopes, type Targets } from "./scopes.js";

export type GateStepOptions = {
  preset: Preset; scopes: Scopes; cwd?: string; realpath?: Realpath; plan?: Plan; now: number; tainted: boolean;
  /* The audit of an unasked step has always applied scopes while tainted (the plan still sees the taint). Kept as it
     was; the asked path never does. */
  scopesWhileTainted?: boolean;
};

export function gateStep(tier: 1 | 2 | 3, facts: ToolCallFacts, signals: readonly Signal[], o: GateStepOptions) {
  /* The step's targets, read at most once and only when scopes or the plan ask (a command line is parsed once, not twice). */
  let read: { t: Targets | undefined } | undefined;
  const targets = () => (read ??= { t: targetsOf(facts) }).t;
  const scopedStep = o.tainted && !o.scopesWhileTainted ? { tier, scoped: false } : applyScopes(tier, facts, signals, { preset: o.preset, scopes: o.scopes, cwd: o.cwd, realpath: o.realpath, targets });
  const planned = planStep(scopedStep.tier, facts, signals, { plan: o.plan, preset: o.preset, now: o.now, cwd: o.cwd, realpath: o.realpath, tainted: o.tainted, targets });
  return { tier: planned.tier, scoped: scopedStep.scoped && !planned.raised, planned };
}

/* gateStep in the shape runDrill takes (packages/core/src/drill.ts): the tier, and the plan's code when there is one. */
export const drillDial: DrillDial = (tier, facts, signals, cfg) => {
  const { planned } = gateStep(tier, facts, signals, cfg);
  return { tier: planned.tier, plan: planned.code, action: planned.action, stepUp: planned.stepUp };
};
