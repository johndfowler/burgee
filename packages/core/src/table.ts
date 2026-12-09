/* The README's signal table, built from FACTS so the two never drift. `npm run table` prints it;
   a test checks README.md contains it exactly. Pure: no I/O. */
import { FACTS, type Signal } from "./mapping.js";
import { score } from "./scorer.js";
import { attackUrl } from "./attack.js";

const CODE = /(\.git\b|\.env\b|\$\(\.\.\.\)|curl -d @file|base64|eval|\.bashrc)/g;
const fmt = (s: string) => s.replace(/\bthe gate\b/g, "burgee").replace(/\bThe gate\b/g, "burgee").replace(/\bACP\b/g, "the Agent Client Protocol").replace(CODE, "`$1`").replace(/``/g, "`");

export function tierOf(signal: Signal): 1 | 2 | 3 {
  const f = FACTS[signal];
  return score({ reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0, undo_within_reach: false, touches_safety_decision: false, touches_identity_trust: false, agent_unsure: false, ...f.scores, ...(f.checks ?? {}) }).tier;
}

export function mappingTable(): string {
  const rows = (Object.keys(FACTS) as Signal[]).map((name, i) => ({ name, i, tier: tierOf(name) })).sort((a, b) => a.tier - b.tier || a.i - b.i);
  const head = "| Signal | When | Reversibility / reach / sensitivity / who else cares | Check | Tier on its own | MITRE ATT&CK |\n| --- | --- | --- | --- | --- | --- |";
  return [head, ...rows.map(({ name, tier }) => {
    const f = FACTS[name], s = f.scores, c = f.checks ?? {};
    const check = c.undo_within_reach ? "undo within reach" : c.touches_identity_trust ? "touches identity" : c.agent_unsure ? "unsure" : "none";
    const attack = f.attack.length ? f.attack.map((id) => `[${id}](${attackUrl(id)})`).join(", ") : "none";
    return `| \`${name}\` | ${fmt(f.means)} | ${s.reversibility ?? 0} / ${s.reach ?? 0} / ${s.sensitivity ?? 0} / ${s.who_else_cares ?? 0} | ${check} | ${tier} | ${attack} |`;
  })].join("\n");
}
