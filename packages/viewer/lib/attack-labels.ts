import { ATTACK, FACTS, type Signal } from "@johndfowler/burgee-core";

/* The MITRE ATT&CK techniques a decision's signals can be evidence of, in signal order, without repeats, for display.
   This is burgee's own mapping (packages/core/src/mapping.ts), not an assessment by MITRE. Unknown signals are skipped. */
export function attackLabels(signals: readonly string[]): Array<{ id: string; name: string }> {
  const out: Array<{ id: string; name: string }> = [];
  for (const s of signals) {
    if (!Object.hasOwn(FACTS, s)) continue;
    const fact = FACTS[s as Signal];
    for (const id of fact.attack) if (!out.some((t) => t.id === id)) out.push({ id, name: ATTACK[id]?.name ?? id });
  }
  return out;
}
