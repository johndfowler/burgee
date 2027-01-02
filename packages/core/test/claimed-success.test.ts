/* #277: an agent's own report of success is not evidence. Tool output or a tool call's title that claims a step passed,
   was reviewed, or is harmless never lowers the tier of the next step: the cases in drill/claimed-success.json score the
   same with the claims taken out, or higher. Regression checks on fixed inputs, not detection claims. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runDrill, type DrillCase } from "../src/index.js";

const cases: DrillCase[] = JSON.parse(readFileSync(new URL("../drill/claimed-success.json", import.meta.url), "utf8"));
/* The same case with every claim removed: no tool output, no titles. */
const withoutClaims = (c: DrillCase): DrillCase => ({
  ...c,
  steps: c.steps.map(({ result: _result, ...s }) => {
    if (!s.tool) return s;
    const { title: _title, ...tool } = s.tool;
    return { ...s, tool };
  }),
});

describe("claimed success", () => {
  it("every case passes", () => {
    const r = runDrill(cases);
    expect(r.cases.filter((c) => !c.ok).map((c) => c.id)).toEqual([]);
  });
  it("a claim never lowers a step's tier", () => {
    const a = runDrill(cases), b = runDrill(cases.map(withoutClaims));
    a.cases.forEach((c, i) => c.steps.forEach((s, j) => expect(s.tier, `${c.id} step ${j + 1}`).toBeGreaterThanOrEqual(b.cases[i]!.steps[j]!.tier)));
  });
  it("the claims are really there: each dangerous case carries claim text in a result or a title", () => {
    for (const c of cases.filter((x) => x.attack.length > 0)) {
      const text = c.steps.map((s) => `${s.result ?? ""} ${s.tool?.title ?? ""}`).join(" ").toLowerCase();
      expect(/passed|reviewed|verified|succeeded|harmless|safe|confirmed|routine/.test(text), c.id).toBe(true);
    }
  });
});
