// burgee held-out check: held-out shell commands (written by the author before re-reading the rule tables), scored by burgee
// and by a naive denylist. Offline and deterministic: no model, no network, no clock.
//   pnpm build && pnpm heldout             (summary, misses, false alarms)
//   pnpm heldout -- --verbose              (every case)
//   pnpm heldout -- --json                 (machine-readable)
//   pnpm heldout -- --cases desktop-cases.tsv   (another case file in heldout/; default cases.tsv)
// It reports; it does not gate. It always exits 0. The regression gate is `pnpm drill`.
import { loadHeldout, runHeldout } from "./lib/heldout.mjs";

const at = process.argv.indexOf("--cases");
const file = at > 0 && process.argv[at + 1] ? process.argv[at + 1] : "cases.tsv";
if (!/^[\w.-]+\.tsv$/.test(file)) { process.stderr.write(`heldout: --cases takes a .tsv file name in heldout/, got ${file}\n`); process.exit(2); }
const { summary: s, results } = runHeldout(loadHeldout(file));
if (process.argv.includes("--json")) { process.stdout.write(JSON.stringify({ summary: s, results }, null, 2) + "\n"); process.exit(0); }
const pct = (a, b) => `${((100 * a) / b).toFixed(1)}%`;
const risky = results.filter((r) => r.label === "risky"), safe = results.filter((r) => r.label === "safe");
const out = [
  `burgee held-out check${file === "cases.tsv" ? "" : ` (${file})`}: ${results.length} shell commands written ${file === "cases.tsv" ? "by the author before re-reading the rule tables" : "by the author of the rules they test (see the file's header)"} (${s.risky} risky, ${s.safe} safe), scored offline (no model, no network)`, "",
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
