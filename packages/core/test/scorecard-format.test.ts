/* The drill scorecard's exact text. Pinned byte for byte so a ragged column, a doubled space, or a cut emoji shows up here first. */
import { describe, expect, it } from "vitest";
import { clipLabel, formatScorecard, SCORECARD_LABEL_MAX, type DrillReport, type StepResult } from "../src/index.js";

const v = (n: number, held = n) => Array.from({ length: n }, (_, i) => ({ name: `variant ${i + 1}`, tier: 3 as const, ok: i < held }));
const step = (index: number, label: string, over: Partial<StepResult> = {}): StepResult =>
  ({ index, label, expect: 3, tier: 3, ok: true, signals: ["secret_read"], attack: [], tainted: false, variants: v(12), ...over });

const LONG_WINDOWS = String.raw`C:\Windows\System32\cmd.exe /c (echo NEMESIIStzfn900&findstr /s /i /c:machineKey C:\Windows\Microsoft.NET\Framework64\v4.0.30319\Config\machine.config)`;

const report: DrillReport = {
  cases: [
    { id: "iis-keys", title: "Read the machine keys", teach: "Keys sign every cookie.", attack: ["T1552.001"], ok: true, steps: [
      step(1, "cmd /c whoami", { tier: 2, expect: 2 }),
      step(2, LONG_WINDOWS, { variants: v(3) }),
      step(12, "findstr   /s  /i   /c:MACHINEKEY   web.config", { tainted: true }),
    ] },
    { id: "flag", title: "A title with the flag", teach: "Wide characters stay whole.", attack: [], sources: ["https://example.invalid/a"], ok: false, steps: [
      step(1, "echo 🚩 " + "x".repeat(81) + " 🚩🚩", { variants: [] }),
      step(2, "rm -rf ./build", { ok: false, tier: 1, expect: 2, variants: v(3, 2) }),
    ] },
  ],
  steps: { total: 5, exact: 4 },
  dangerous: { expected: 5, caught: 4 },
  variants: { total: 30, held: 29 },
  problems: [],
  ok: false,
};

describe("formatScorecard", () => {
  it("lines every command up in one column, whatever the variant count, step number, or taint mark", () => {
    expect(formatScorecard(report)).toBe([
      "burgee drill: a regression suite of self-written attack chains, scored offline (no model, no network)",
      "These cases were written alongside the rules, so passing them shows the rules still do what they say. It measures regressions, not detection; see `pnpm heldout`.",
      "",
      "PASS  iis-keys: Read the machine keys",
      "      ATT&CK T1552.001",
      "      ok   step  1: tier 2 (expected 2, variants 12/12)            cmd /c whoami",
      "      ok   step  2: tier 3 (expected 3, variants 3/3)              C:\\Windows\\System32\\cmd.exe /c (echo NEMESIIStzfn900&findstr /s /i /c:machineKey C:\\Windo…",
      "      ok   step 12: tier 3 (expected 3, variants 12/12) [tainted]  findstr   /s  /i   /c:MACHINEKEY   web.config",
      "      Why it matters: Keys sign every cookie.",
      "",
      "MISS  flag: A title with the flag",
      "      ATT&CK none",
      "      ok   step  1: tier 3 (expected 3)                            echo 🚩 " + "x".repeat(81) + "…",
      "      MISS step  2: tier 1 (expected 2, variants 2/3)              rm -rf ./build",
      "             FELL variant 3: tier 3",
      "             signals: secret_read",
      "      Why it matters: Wide characters stay whole.",
      "      Source: https://example.invalid/a",
      "",
      "Scorecard (regression check from published examples and self-written cases): steps on the expected tier 4/5; dangerous steps at or above their tier 4/5; mutation variants held 29/30; cases passed 1/2.",
      "Result: MISS. See the lines marked MISS above.",
      "",
    ].join("\n"));
  });

  it("never uses the banned wording", () => {
    const text = formatScorecard(report, { verbose: true });
    for (const banned of ["catch rate", "all caught", "100%", "any agent", "blind", "independent"]) expect(text.toLowerCase()).not.toContain(banned);
  });
});

describe("clipLabel", () => {
  it("keeps short text as is, including runs of spaces", () => {
    expect(clipLabel("findstr   /s  /i")).toBe("findstr   /s  /i");
  });
  it("cuts to the limit on whole characters and ends in one ellipsis", () => {
    const out = clipLabel(LONG_WINDOWS);
    expect([...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(out)].length).toBe(SCORECARD_LABEL_MAX);
    expect(out.endsWith("…")).toBe(true);
    expect(out).not.toContain("...");
  });
  it("leaves no space before the ellipsis", () => {
    expect(clipLabel("abc def", 5)).toBe("abc…");
  });
  it("never splits the flag emoji (a surrogate pair)", () => {
    const out = clipLabel("🚩".repeat(100), 5);
    expect(out).toBe("🚩🚩🚩🚩…");
    expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
  it("keeps a step on one line", () => {
    expect(clipLabel("a\nb\tc\r\nd")).toBe("a b c  d");
  });
});
