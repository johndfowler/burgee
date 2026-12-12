/* ATT&CK pressure points closed on 2026-12-12: T1550.001, T1550.004, T1563.001, T1571, T1546.016. burgee's own mapping;
   MITRE has not reviewed it. Each rule has the forms it must gate, look-alikes it must leave alone, and the open forms
   pinned as gaps. The cases live in a JSON fixture. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mapToolCall, FACTS, ATTACK } from "../src/index.js";

type Step = { command?: string; tool?: { kind: string; name?: string; rawInput: Record<string, unknown> } };
type Fixture = {
  gated: Array<Step & { id: string; signal: string }>;
  alike: Array<Step & { signals: string[] }>;
  gaps: Array<Step & { id: string; why: string; signals: string[] }>;
};
const fx = JSON.parse(readFileSync(new URL("./fixtures/pressure-points-t1550-t1563-t1571-t1546.json", import.meta.url), "utf8")) as Fixture;
const run = (s: Step) => mapToolCall(s.tool ?? { kind: "execute", rawInput: { command: s.command } }, { cwd: "/work" }).signals as string[];
const label = (s: Step) => s.command ?? `${s.tool!.name} ${String(s.tool!.rawInput.path)}`;

describe("the forms each closed pressure point must gate", () => {
  it.each(fx.gated.map((g) => [g.id, label(g), g] as const))("%s: %s", (_id, _l, g) => expect(run(g)).toContain(g.signal));
});

describe("look-alikes stay as they were", () => {
  it.each(fx.alike.map((a) => [label(a), a] as const))("%s", (_l, a) => { const s = run(a); for (const x of a.signals) expect(s).not.toContain(x); });
});

describe("open forms stay written down (docs/threat-model.md)", () => {
  it.each(fx.gaps.map((g) => [g.id, g.why, g] as const))("%s: %s", (_id, _why, g) => { const s = run(g); for (const x of g.signals) expect(s).not.toContain(x); });
});

describe("the signals cite the techniques, and every cited ID is checked", () => {
  const cites: Array<[string, string]> = [["upload", "T1550.001"], ["upload", "T1550.004"], ["identity", "T1563.001"], ["security_weakened", "T1571"], ["runs_later", "T1546.016"], ["privileged", "T1546.016"]];
  it.each(cites)("%s cites %s", (signal, id) => {
    expect((FACTS as Record<string, { attack: string[] }>)[signal]!.attack).toContain(id);
    expect(ATTACK[id]).toBeDefined();
  });
});
