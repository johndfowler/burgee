// One asked shell step, the way the gate runs it today (packages/proxy/src/proxy.ts): mapToolCall, learnToolCall on the
// ask, then on the in-progress update learnToolCall + learnToolRun, with scopes and the plan dial in between.
// scripts/bench.mjs times it per step. Keep it in step with proxy.ts when the gate's sequence changes.
import { mapToolCall, score, emptySession, learnToolCall, learnToolRun } from "../packages/core/dist/index.js";
import { applyScopes, planStep } from "../packages/proxy/dist/index.js";

const cwd = "/work/demo";
const scopes = { paths: [], branches: [], hosts: [] };
export function gatePath(facts) {
  const s0 = emptySession();
  const m = mapToolCall(facts, { cwd, session: s0 });
  let s = learnToolCall(s0, facts, { cwd });
  const tier = score(m.answers).tier;
  applyScopes(tier, facts, m.signals, { preset: "standard", scopes, cwd });
  planStep(tier, facts, m.signals, { plan: { actions: [] }, preset: "standard", now: 0, cwd });
  s = learnToolCall(s, facts, { cwd });
  return learnToolRun(s, facts, { cwd });
}
