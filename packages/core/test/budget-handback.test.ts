/* Hand back near the cap (budget.handBackAt): the mark, the policy's decision, the person's yes, and the spend summary.
   Every input and expected value is in test/fixtures/budget-handback.json. Pure: no clock, no network, no model. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_BUDGET, DEFAULT_HAND_BACK_AT, REASON_TEXT, ackHandBack, budgetHandBack, checkCorpus, decide, formatBudgetHandBack, formatScorecard, handBackMark, newBudget, refund, runDrill, spend, validBudget,
  type BudgetConfig, type BudgetState, type DrillCase,
} from "../src/index.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/budget-handback.json", import.meta.url), "utf8"));
const DRILL: DrillCase[] = JSON.parse(readFileSync(new URL("../drill/budget-handback.json", import.meta.url), "utf8"));
type FxBudget = { cap: number; points?: { "1": number; "2": number }; handBackAt?: number | null };
const cfgOf = (b: FxBudget): BudgetConfig => ({
  cap: b.cap, points: { 1: b.points?.["1"] ?? DEFAULT_BUDGET.points[1], 2: b.points?.["2"] ?? DEFAULT_BUDGET.points[2] },
  ...(b.handBackAt !== undefined ? { handBackAt: b.handBackAt } : {}),
});

describe("budget hand-back near the cap", () => {
  it("the gate's default is 0.8; the core's DEFAULT_BUDGET leaves it off", () => {
    expect(DEFAULT_HAND_BACK_AT).toBe(0.8);
    expect(DEFAULT_BUDGET.handBackAt).toBeUndefined();
    expect(handBackMark(DEFAULT_BUDGET)).toBeUndefined();
  });

  it("the mark is the smallest whole number of points at or above the fraction of the cap", () => {
    for (const m of FX.marks as Array<FxBudget & { mark: number | null }>) {
      expect(handBackMark(cfgOf(m)), JSON.stringify(m)).toBe(m.mark ?? undefined);
    }
  });

  it("validBudget accepts a fraction above 0 and below 1, or null", () => {
    for (const v of FX.valid as Array<{ handBackAt: number | null; ok: boolean }>) {
      expect(validBudget({ ...DEFAULT_BUDGET, handBackAt: v.handBackAt }), String(v.handBackAt)).toBe(v.ok);
    }
  });

  it("decide hands back near the cap, refuses over it, and never hands back tier 3", () => {
    for (const d of FX.decisions as Array<{ why: string; budget: FxBudget; state: BudgetState; tier: 1 | 2 | 3; person?: boolean; whenNoPerson?: "deny" | "forward"; expect: object }>) {
      const r = decide(d.tier, d.state, { budget: cfgOf(d.budget), whenNoPerson: d.whenNoPerson ?? "deny" }, d.person ?? true);
      expect(r, d.why).toEqual(d.expect);
    }
  });

  it("a yes stops the asking; spend and refund keep it; a fresh budget asks again", () => {
    const cfg = cfgOf({ cap: 20, handBackAt: 0.5 });
    let s = spend(newBudget(), 2, cfg);
    expect(budgetHandBack(s, 1, cfg)).toBe(true);
    /* A no: the reserved points come back and the hand-back stays armed. */
    s = refund(spend(s, 1, cfg), 1, cfg);
    expect(s).toEqual({ spent: 10, actions: 1 });
    expect(budgetHandBack(s, 1, cfg)).toBe(true);
    /* A yes: it does not ask again, through later spends and refunds. */
    s = ackHandBack(spend(s, 1, cfg));
    expect(budgetHandBack(s, 1, cfg)).toBe(false);
    s = refund(spend(spend(s, 1, cfg), 1, cfg), 1, cfg);
    expect(s).toEqual({ spent: 12, actions: 3, handedBack: true });
    expect(budgetHandBack(s, 2, cfg)).toBe(false);
    expect(budgetHandBack(newBudget(), 1, cfg)).toBe(false);
  });

  it("the summary is declared budget versus actual, numbers and fixed words only", () => {
    const i = FX.summary.input;
    expect(formatBudgetHandBack({ spent: i.spent, actions: i.actions, tier: i.tier, cfg: cfgOf(i.budget) })).toBe(FX.summary.text);
    expect(formatBudgetHandBack({ spent: 1, actions: 1, tier: 1, cfg: cfgOf({ cap: 2, handBackAt: 0.5 }) })).toContain("over 1 action, 1 left");
    expect(REASON_TEXT.budget_hand_back).toMatch(/^Most of this session's blast-radius budget is spent\./);
  });

  it("the drill cases run the gate's own decide: hand back near the cap, stop at the cap, off with null", () => {
    const r = runDrill(DRILL);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.budgets).toEqual({ expected: 15, matched: 15 });
    expect(r.cases.map((c) => c.steps.map((s) => s.budget!.result).join(","))).toEqual([
      "none,none,hand_back,none,none,exhausted", "none,hand_back,hand_back,none,exhausted", "none,none,none,exhausted",
    ]);
    const card = formatScorecard(r);
    expect(card).toContain("[budget 20/25 hand_back]");
    expect(card).toContain("Budget checks: hand-backs near the cap and stops at the cap as expected 15/15.");
    expect(card).not.toContain("Plan checks");
  });

  it("a wrong budget expectation is a MISS, and a malformed budget case is a corpus problem", () => {
    const flipped: DrillCase[] = [{ ...DRILL[0]!, steps: DRILL[0]!.steps.map((s, i) => (i === 2 ? { ...s, expectBudget: "none" as const } : s)) }];
    const r = runDrill(flipped);
    expect(r.ok).toBe(false);
    expect(r.budgets).toEqual({ expected: 6, matched: 5 });
    const bad = [
      { ...DRILL[0]!, id: "bad-fraction", config: { budget: { cap: 10, handBackAt: 1 } } },
      { ...DRILL[0]!, id: "bad-expect", steps: [{ command: "ls", expect: 1 as const, expectBudget: "maybe" as never }] },
      { ...DRILL[0]!, id: "no-budget", config: {}, steps: [{ command: "ls", expect: 1 as const, expectBudget: "none" as const, answer: "perhaps" as never }] },
    ];
    expect(checkCorpus(bad)).toEqual([
      "bad-fraction: budget must have whole-number points and a handBackAt above 0 and below 1 (or null)",
      "bad-expect step 1: expectBudget must be none, hand_back, or exhausted",
      "no-budget step 1: expectBudget needs a budget in the case's config",
      "no-budget step 1: answer must be yes or no",
    ]);
  });
});
