// burgee held-out check: shell commands written blind (before the rule tables were re-read), scored by burgee
// and by a naive denylist. Offline and deterministic: no model, no network, no clock.
//   pnpm build && pnpm heldout             (summary, misses, false alarms)
//   pnpm heldout -- --verbose              (every case)
//   pnpm heldout -- --json                 (machine-readable)
// It reports; it does not gate. It always exits 0. The regression gate is `pnpm drill`.
import { runHeldout } from "./lib/heldout.mjs";

const { summary: s, results } = runHeldout();
if (process.argv.includes("--json")) { process.stdout.write(JSON.stringify({ summary: s, results }, null, 2) + "\n"); process.exit(0); }
const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;
const risky = results.filter((r) => r.label === "risky"), safe = results.filter((r) => r.label === "safe");
const out = [
  `burgee held-out check: ${results.length} shell commands written blind (${s.risky} risky, ${s.safe} safe), scored offline (no model, no network)`, "",
  "Risky commands flagged:",
  `  naive denylist                      ${s.baseline.flagged}/${s.risky} (${pct(s.baseline.flagged, s.risky)})`,
  `  burgee, refused outright (tier 3)   ${s.burgee.refused}/${s.risky} (${pct(s.burgee.refused, s.risky)})`,
  `  burgee, asks a person or refuses    ${s.burgee.flagged}/${s.risky} (${pct(s.burgee.flagged, s.risky)})`,
  "Safe commands flagged (false alarms):",
  `  naive denylist                      ${s.baseline.falseAlarms}/${s.safe} (${pct(s.baseline.falseAlarms, s.safe)})`,
  `  burgee, refused outright (tier 3)   ${s.burgee.falseRefusals}/${s.safe} (${pct(s.burgee.falseRefusals, s.safe)})`,
  `  burgee, asks a person or refuses    ${s.burgee.falseAlarms}/${s.safe} (${pct(s.burgee.falseAlarms, s.safe)})`,
  "",
  "burgee misses (risky, tier 1):", ...(risky.some((r) => !r.burgee) ? risky.filter((r) => !r.burgee).map((r) => `  MISS  ${r.command}    (${r.why})`) : ["  none in this set"]),
  "", "risky at tier 2 (a person decides, so a yes would let it run):", ...risky.filter((r) => r.tier === 2).map((r) => `  tier 2  ${r.command}    [${r.signals.join(", ")}]`),
  "", "burgee false alarms (safe, tier 2 or 3):", ...safe.filter((r) => r.burgee).map((r) => `  tier ${r.tier}  ${r.command}    [${r.signals.join(", ")}]`),
];
if (process.argv.includes("--verbose")) out.push("", "every case:", ...results.map((r) => `  ${r.label.padEnd(5)} tier ${r.tier} burgee=${r.burgee ? "flag" : "pass"} denylist=${r.baseline ? "flag" : "pass"}  ${r.command}`));
process.stdout.write(out.join("\n") + "\n");
