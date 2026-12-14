/* 1.0 item 15: cost pressure points, pure. */
import { describe, expect, it } from "vitest";
import { costPressure, newPressure, type BudgetConfig, type PressureState } from "../src/budget.js";

const cfg: BudgetConfig = { cap: 100, points: { 1: 1, 2: 10 } };
function run(costs: number[]): string[][] {
  let s: PressureState = newPressure(); let spent = 0; const out: string[][] = [];
  for (const c of costs) { spent += c; const r = costPressure(s, c, spent, cfg); s = r.state; out.push(r.events); }
  return out;
}

describe("costPressure", () => {
  it("reports cap_80 once, on the step that reaches 80% of the cap", () => {
    const ev = run([10, 10, 10, 10, 10, 10, 10, 10, 10]);
    expect(ev.flat().filter((e) => e === "cap_80")).toHaveLength(1);
    expect(ev[7]).toContain("cap_80");
  });
  it("reports a cost jump past the recent baseline, not twice in a row, and only with enough history", () => {
    expect(run([1, 1, 1, 10]).flat()).toEqual([]);
    const ev = run([1, 1, 1, 1, 1, 10, 10, 1]);
    expect(ev[5]).toEqual(["cost_jump"]);
    expect(ev[6]).toEqual([]);
  });
  it("ignores steps that cost nothing, and is deterministic", () => {
    expect(run([0, 0, 0, 0, 0, 0, 1]).flat()).toEqual([]);
    expect(run([1, 1, 1, 1, 1, 10, 1, 1, 10])).toEqual(run([1, 1, 1, 1, 1, 10, 1, 1, 10]));
  });
});
