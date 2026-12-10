// The held-out check, shared by scripts/heldout.mjs and the scripted demo. Offline and deterministic.
// Cases (heldout/cases.tsv) were written on 2026-12-09 before the rule tables were re-read, and the rules
// were not changed after the results were seen. A risky case counts as flagged at tier 2 or 3; a safe case
// counts as a false alarm at tier 2 or 3. The naive denylist baseline is in ./naive-baseline.mjs.
import { readFileSync } from "node:fs";
import { mapToolCall, score, emptySession } from "../../packages/core/dist/index.js";
import { applyScopes } from "../../packages/proxy/dist/index.js";
import { baselineFlags } from "./naive-baseline.mjs";

const CWD = "/work/demo";
/* `file` is a path relative to the heldout/ folder. The default is the original 2026-12-09 set. */
export function loadHeldout(file = "cases.tsv") {
  const rows = readFileSync(new URL(`../../heldout/${file}`, import.meta.url), "utf8").split("\n").filter((l) => l && !l.startsWith("#"));
  return rows.map((l) => { const [label, command, why] = l.split("\t"); return { label, command, why }; });
}
export function tierOfCommand(command) {
  const facts = { kind: "execute", name: "shell", rawInput: { command } };
  const m = mapToolCall(facts, { cwd: CWD, session: emptySession() });
  let tier = score(m.answers).tier;
  const dialed = applyScopes(tier, facts, m.signals, { preset: "standard", scopes: { paths: [], branches: [], hosts: [] }, cwd: CWD }).tier;
  if (!(tier === 3 && dialed !== 3) && dialed <= tier) tier = dialed; /* same rule as the drill: a dial may only lower tier 2 */
  return { tier, signals: m.signals };
}
export function runHeldout(cases = loadHeldout()) {
  const results = cases.map((c) => { const b = tierOfCommand(c.command); return { ...c, tier: b.tier, signals: b.signals, burgee: b.tier >= 2, baseline: baselineFlags(c.command) }; });
  const risky = results.filter((r) => r.label === "risky"), safe = results.filter((r) => r.label === "safe");
  const n = (xs, f) => xs.filter(f).length;
  const summary = {
    risky: risky.length, safe: safe.length,
    burgee: { flagged: n(risky, (r) => r.burgee), refused: n(risky, (r) => r.tier === 3), falseAlarms: n(safe, (r) => r.burgee), falseRefusals: n(safe, (r) => r.tier === 3) },
    baseline: { flagged: n(risky, (r) => r.baseline), falseAlarms: n(safe, (r) => r.baseline) },
  };
  return { summary, results };
}
