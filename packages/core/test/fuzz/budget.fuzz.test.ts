/* Property tests: the session budget. Run any sequence of actions through it the way the gate does
   (spend only when it fits, refund when a person says no): spent is never negative and never over the cap. */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, ackHandBack, budgetHandBack, costOf, decide, fits, handBackMark, newBudget, refund, spend, validBudget, type BudgetConfig, type BudgetState } from "../../src/index.js";
import { params, TIMEOUT } from "./settings.js";

const config: fc.Arbitrary<BudgetConfig> = fc.oneof(
  fc.constant(DEFAULT_BUDGET),
  fc.record({ cap: fc.integer({ min: 0, max: 1_000_000 }), p1: fc.integer({ min: 0, max: 1000 }), extra: fc.integer({ min: 0, max: 1000 }) })
    .map(({ cap, p1, extra }) => ({ cap, points: { 1: p1, 2: p1 + extra } })),
);
const tier = fc.constantFrom<1 | 2 | 3>(1, 2, 3);
const step = fc.record({ tier, refunded: fc.boolean() });

describe("budget", () => {
  it("generated configs are valid", async () => {
    await fc.assert(fc.property(config, (c) => { expect(validBudget(c)).toBe(true); }), params());
  }, TIMEOUT);

  it("spent never goes negative and never exceeds the cap, whatever the sequence", async () => {
    await fc.assert(fc.property(config, fc.array(step, { maxLength: 300 }), (cfg, steps) => {
      let s: BudgetState = newBudget();
      for (const { tier: t, refunded } of steps) {
        if (fits(s, t, cfg)) {
          s = spend(s, t, cfg);
          if (refunded) s = refund(s, t, cfg);
        }
        expect(s.spent).toBeGreaterThanOrEqual(0);
        expect(s.spent).toBeLessThanOrEqual(cfg.cap);
        expect(s.actions).toBeGreaterThanOrEqual(0);
      }
    }), params());
  }, TIMEOUT);

  it("a refund never goes below zero, even with nothing spent", async () => {
    await fc.assert(fc.property(config, tier, fc.nat(1000), fc.nat(10), (cfg, t, spent, actions) => {
      const r = refund({ spent, actions }, t, cfg);
      expect(r.spent).toBeGreaterThanOrEqual(0);
      expect(r.actions).toBeGreaterThanOrEqual(0);
    }), params());
  }, TIMEOUT);

  it("tier 3 never fits and never costs; fits never changes the state", async () => {
    await fc.assert(fc.property(config, fc.nat(1000), (cfg, spent) => {
      const s = { spent, actions: 1 };
      expect(fits(s, 3, cfg)).toBe(false);
      expect(costOf(3, cfg)).toBe(0);
      fits(s, 1, cfg);
      expect(s).toEqual({ spent, actions: 1 });
    }), params());
  }, TIMEOUT);

  it("the policy never lets through an action that would go over the cap, and never tier 3", async () => {
    await fc.assert(fc.property(config, tier, fc.nat(2_000_000), fc.boolean(), fc.constantFrom<"deny" | "forward">("deny", "forward"), (budget, t, spent, person, whenNoPerson) => {
      const r = decide(t, { spent, actions: 0 }, { budget, whenNoPerson }, person);
      if (r.decision !== "deny") {
        expect(t).not.toBe(3);
        expect(spent + costOf(t, budget)).toBeLessThanOrEqual(budget.cap);
      }
      expect(r.cost).toBeGreaterThanOrEqual(0);
    }), params());
  }, TIMEOUT);

  /* Hand back near the cap (budget.handBackAt): it only turns an allow into a forward, never a deny into anything else. */
  const fraction = fc.oneof(fc.constant(null), fc.double({ min: 0.001, max: 0.999, noNaN: true }));
  it("the hand-back never lets through more than the cap allows, never touches tier 3, and only adds asks", async () => {
    await fc.assert(fc.property(config, fraction, tier, fc.nat(2_000_000), fc.boolean(), fc.boolean(), fc.constantFrom<"deny" | "forward">("deny", "forward"), (base, handBackAt, t, spent, acked, person, whenNoPerson) => {
      const budget = { ...base, handBackAt };
      expect(validBudget(budget)).toBe(true);
      const state: BudgetState = { spent, actions: 0, ...(acked ? { handedBack: true } : {}) };
      const r = decide(t, state, { budget, whenNoPerson }, person);
      const off = decide(t, state, { budget: { ...base, handBackAt: null }, whenNoPerson }, person);
      if (r.decision !== "deny") expect(spent + costOf(t, budget)).toBeLessThanOrEqual(budget.cap);
      if (t === 3) expect(r).toEqual(off);
      if (r.reason === "budget_hand_back") {
        expect(r.decision).toBe("forward");
        expect(acked).toBe(false);
        expect(spent).toBeGreaterThanOrEqual(handBackMark(budget)!);
      }
      /* Compared with the hand-back off: the same answer, or an allow that became a forward (or, with nobody to ask, a deny). */
      if (r.decision !== off.decision) expect(off.decision).toBe("allow");
      if (off.decision === "deny") expect(r).toEqual(off);
    }), params());
  }, TIMEOUT);

  it("a yes to the hand-back survives any sequence of spends and refunds", async () => {
    await fc.assert(fc.property(config, fc.array(step, { maxLength: 100 }), (cfg, steps) => {
      let s: BudgetState = ackHandBack(newBudget());
      for (const { tier: t, refunded } of steps) {
        if (fits(s, t, cfg)) { s = spend(s, t, cfg); if (refunded) s = refund(s, t, cfg); }
        expect(s.handedBack).toBe(true);
        expect(budgetHandBack(s, t, { ...cfg, handBackAt: 0.5 })).toBe(false);
      }
    }), params());
  }, TIMEOUT);
});
