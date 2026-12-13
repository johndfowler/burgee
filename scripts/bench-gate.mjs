// One asked shell step, the way the gate runs it today (packages/proxy/src/proxy.ts): mapToolCall, learnToolCall on the
// ask (reusing that mapping), then on the in-progress update learnToolCall + learnToolRun, with the dial (gateStep) in between.
// scripts/bench.mjs times it per step. Keep it in step with proxy.ts when the gate's sequence changes.
import { mapToolCall, score, emptySession, learnToolCall, learnToolRun } from "../packages/core/dist/index.js";
import { gateStep } from "../packages/proxy/dist/dial.js";

const cwd = "/work/demo";
const scopes = { paths: [], branches: [], hosts: [] };
export function gatePath(facts) {
  const s0 = emptySession();
  const m = mapToolCall(facts, { cwd, session: s0 });
  let s = learnToolCall(s0, facts, { cwd }, m);
  const tier = score(m.answers).tier;
  gateStep(tier, facts, m.signals, { preset: "standard", scopes, cwd, plan: { actions: [] }, now: 0, tainted: false });
  s = learnToolCall(s, facts, { cwd });
  return learnToolRun(s, facts, { cwd });
}
