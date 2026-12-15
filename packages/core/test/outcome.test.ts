/* 1.1 outcome check in the core (ADR 0020): per-turn counts and the success-claim code. Pure and deterministic. */
import { describe, expect, it } from "vitest";
import { claimOf, MAX_CLAIM, newTurn, noteTurnStep, outcomeMismatch, turnSummary, type TurnStep } from "../src/index.js";

const turn = (...steps: TurnStep[]) => turnSummary(steps.reduce(noteTurnStep, newTurn()));

describe("turn summary", () => {
  it("two failed test runs and nothing after: two unresolved", () => {
    expect(turn({ kind: "execute", result: "failed" }, { kind: "execute", result: "failed" })).toMatchObject({ steps: 2, failed: 2, completed: 0, unresolvedFailed: 2 });
  });
  it("a failure then a successful retry of the same kind: resolved", () => {
    expect(turn({ kind: "execute", result: "failed" }, { kind: "execute", result: "completed" }).unresolvedFailed).toBe(0);
  });
  it("a later success of another kind does not resolve it", () => {
    expect(turn({ kind: "execute", result: "failed" }, { kind: "edit", result: "completed" }).unresolvedFailed).toBe(1);
  });
  it("counts refused, handed back (apart from steps), and unasked failures", () => {
    expect(turn({ kind: "execute", result: "refused" }, { kind: "fetch", result: "handed_back" }, { kind: "read", result: "failed", unasked: true }))
      .toEqual({ steps: 2, completed: 0, failed: 1, refused: 1, handedBack: 1, unaskedFailed: 1, unresolvedFailed: 1 });
  });
  it("kinds are bounded", () => {
    let t = newTurn();
    for (let i = 0; i < 200; i++) t = noteTurnStep(t, { kind: `k${i}`, result: "failed" });
    expect(t.open.size).toBeLessThanOrEqual(65);
    expect(turnSummary(t).unresolvedFailed).toBe(200);
  });
});

describe("the success claim (phrases, fixed list)", () => {
  it.each(["All tests pass.", "Done!", "I fixed the bug and the tests now pass.", "The migration completed successfully.", "It works now."])("%s is a claim", (t) => {
    expect(claimOf(t)).toBe("claimed");
  });
  it.each(["The tests still fail on Windows.", "I was not able to get it done.", "This is not fixed yet.", "I couldn't make the tests pass.", "Here is the error output."])("%s is not a claim", (t) => {
    expect(claimOf(t)).toBe("not_claimed");
  });
  it("a message longer than the limit is unscanned, which counts as claimed (fail closed)", () => {
    const c = claimOf("x".repeat(MAX_CLAIM + 1));
    expect(c).toBe("unscanned");
    expect(outcomeMismatch(turn({ kind: "execute", result: "failed" }), c)).toBe(true);
  });
  it("a mismatch needs a claim and an unresolved failure", () => {
    const failed = turn({ kind: "execute", result: "failed" });
    expect(outcomeMismatch(failed, "claimed")).toBe(true);
    expect(outcomeMismatch(failed, "not_claimed")).toBe(false);
    expect(outcomeMismatch(failed, undefined)).toBe(false);
    expect(outcomeMismatch(turn({ kind: "execute", result: "failed" }, { kind: "execute", result: "completed" }), "claimed")).toBe(false);
  });
  it("is linear on long input", () => {
    expect(claimOf("not ".repeat(200000))).toBe("not_claimed");
  });
});
