/* gateStep: the one dial the gate, the drill, the demo, the ATT&CK map, and the held-out check share (scopes, then the
   declared plan). Pins the asked path (scopes off while tainted) and the audit path (scopes while tainted, kept as it
   was before the dial moved into one function). */
import { describe, expect, it } from "vitest";
import { scoreToolCall, type ToolCallFacts } from "../src/core/index.js";
import { gateStep } from "../src/gate-step.js";

const cwd = "/work/demo";
const facts: ToolCallFacts = { kind: "execute", rawInput: { command: "rm -rf tmp/build" } };
const base = { preset: "standard" as const, scopes: { paths: ["tmp/**"], branches: [], hosts: [] }, cwd, now: 0 };

describe("gateStep", () => {
  const s = scoreToolCall(facts, { cwd });
  it("lowers a tier 2 step whose every target is in a declared scope", () => {
    expect(s.tier).toBe(2);
    expect(gateStep(s.tier, facts, s.signals, { ...base, tainted: false })).toMatchObject({ tier: 1, scoped: true });
  });
  it("keeps scopes off while the session is tainted (the asked path) and under strict", () => {
    expect(gateStep(s.tier, facts, s.signals, { ...base, tainted: true })).toMatchObject({ tier: 2, scoped: false });
    expect(gateStep(s.tier, facts, s.signals, { ...base, preset: "strict", tainted: false })).toMatchObject({ tier: 2, scoped: false });
  });
  it("applies scopes while tainted only when asked to (the audit of an unasked step)", () => {
    expect(gateStep(s.tier, facts, s.signals, { ...base, tainted: true, scopesWhileTainted: true }).tier).toBe(1);
  });
  it("sends a step outside a declared plan back to a person, after the scope lowered it", () => {
    const r = gateStep(s.tier, facts, s.signals, { ...base, tainted: false, plan: { actions: [{ kind: "read", paths: ["src/**"] }] } });
    expect(r).toMatchObject({ tier: 2, scoped: false });
    expect(r.planned.code).toBe("outside_plan");
  });
});
