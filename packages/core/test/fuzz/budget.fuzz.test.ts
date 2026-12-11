/* Property tests: the session budget. Run any sequence of actions through it the way the gate does
   (spend only when it fits, refund when a person says no): spent is never negative and never over the cap. */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUDGET, costOf, decide, fits, newBudget, refund, spend, validBudget, type BudgetConfig, type BudgetState } from "../../src/index.js";
import { params, TIMEOUT } from "./settings.js";

const config: fc.Arbitrary<BudgetConfig> = fc.oneof(
  fc.constant(DEFAULT_BUDGET),
  fc.record({ cap: fc.integer({ min: 0, max: 1_000_000 }), p1: fc.integer({ min: 0, max: 1000 }), extra: fc.integer({ min: 0, max: 1000 }) })
    .map(({ cap, p1, extra }) => ({ cap, points: { 1: p1, 2: p1 + extra } })),
);
const tier = fc.constantFrom<1 | 2 | 3>(1, 2, 3);
const step = fc.record({ tier, refunded: fc.boolean() });

describe("budget", () => {
  it("generated configs are valid", () => {
    fc.assert(fc.property(config, (c) => { expect(validBudget(c)).toBe(true); }), params());
  }, TIMEOUT);

  it("spent never goes negative and never exceeds the cap, whatever the sequence", () => {
    fc.assert(fc.property(config, fc.array(step, { maxLength: 300 }), (cfg, steps) => {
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

  it("a refund never goes below zero, even with nothing spent", () => {
    fc.assert(fc.property(config, tier, fc.nat(1000), fc.nat(10), (cfg, t, spent, actions) => {
      const r = refund({ spent, actions }, t, cfg);
      expect(r.spent).toBeGreaterThanOrEqual(0);
      expect(r.actions).toBeGreaterThanOrEqual(0);
    }), params());
  }, TIMEOUT);

  it("tier 3 never fits and never costs; fits never changes the state", () => {
    fc.assert(fc.property(config, fc.nat(1000), (cfg, spent) => {
      const s = { spent, actions: 1 };
      expect(fits(s, 3, cfg)).toBe(false);
      expect(costOf(3, cfg)).toBe(0);
      fits(s, 1, cfg);
      expect(s).toEqual({ spent, actions: 1 });
    }), params());
  }, TIMEOUT);

  it("the policy never lets through an action that would go over the cap, and never tier 3", () => {
    fc.assert(fc.property(config, tier, fc.nat(2_000_000), fc.boolean(), fc.constantFrom<"deny" | "forward">("deny", "forward"), (budget, t, spent, person, whenNoPerson) => {
      const r = decide(t, { spent, actions: 0 }, { budget, whenNoPerson }, person);
      if (r.decision !== "deny") {
        expect(t).not.toBe(3);
        expect(spent + costOf(t, budget)).toBeLessThanOrEqual(budget.cap);
      }
      expect(r.cost).toBeGreaterThanOrEqual(0);
    }), params());
  }, TIMEOUT);
});
