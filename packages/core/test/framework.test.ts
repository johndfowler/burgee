/* burgee drill --framework: the map's own checks, the record it prints, and the ACSC agentic AI map against the corpus.
   The map is burgee's own reading of the guidance; these tests keep it honest about what it cites, not about the guidance. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkFramework, formatFrameworkRecord, runFramework, type DrillCase, type DrillReport, type FrameworkMap } from "../src/index.js";

const drill = new URL("../drill/", import.meta.url);
const root = new URL("../../../", import.meta.url);
const load = (d: URL): DrillCase[] => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
const corpus = [...load(drill), ...load(new URL("plans/", drill))];
const acsc: FrameworkMap = JSON.parse(readFileSync(new URL("frameworks/acsc-agentic.json", drill), "utf8"));
const testExists = (p: string) => existsSync(new URL(p, root));

/* A drill report with every corpus case passing, except the ids listed. Enough for runFramework, which reads case ids and ok. */
const report = (failing: string[] = []): DrillReport => {
  const cases = corpus.map((c) => ({ id: c.id, title: c.title, teach: c.teach, attack: c.attack, ok: !failing.includes(c.id), steps: [] }));
  return { cases, steps: { total: 0, exact: 0 }, dangerous: { expected: 0, caught: 0 }, variants: { total: 0, held: 0 }, problems: [], ok: cases.every((c) => c.ok) };
};
const tiny = (controls: FrameworkMap["controls"]): FrameworkMap => ({ ...acsc, controls });
const ctl = { phase: "Designing secure agents", section: "Oversight mechanisms", practice: "Enforce approval in the harness." };

describe("the ACSC agentic AI map (acsc-agentic)", () => {
  it("checks clean against the corpus and the test files it cites", () => {
    expect(checkFramework(acsc, corpus.map((c) => c.id), { testExists })).toEqual([]);
  });
  it("has one entry per recommended best practice, 126, in 22 subsections, numbered in order", () => {
    expect(acsc.controls).toHaveLength(126);
    const sections = [...new Set(acsc.controls.map((c) => c.section))];
    expect(sections).toHaveLength(22);
    const next = new Map<string, number>();
    for (const c of acsc.controls) {
      const [code, n] = c.id.split("-") as [string, string];
      expect(Number(n), c.id).toBe((next.get(code) ?? 0) + 1);
      next.set(code, Number(n));
    }
  });
  it("pins the counts, so a change to the map shows up in review", () => {
    const r = runFramework(acsc, report(), { testExists });
    expect(r.counts).toEqual({ total: 126, covered: 17, partial: 79, not_covered: 30 });
    expect(r.ok).toBe(true);
  });
  it("names its source and the guidance's dates", () => {
    expect(acsc.source).toBe("https://www.cyber.gov.au/publication/careful-adoption-of-agentic-ai-services");
    expect(acsc.published).toBe("2026-05-01");
    expect(acsc.reviewed).toBe("2026-12-11");
  });
});

describe("checkFramework", () => {
  const ids = corpus.map((c) => c.id);
  it("refuses covered with no drill case and no test", () => {
    expect(checkFramework(tiny([{ ...ctl, id: "OV-5", status: "covered", features: ["gate"] }]), ids)).toEqual(["OV-5: covered needs at least one drill case or test"]);
  });
  it("refuses partial or not covered without a note", () => {
    expect(checkFramework(tiny([{ ...ctl, id: "OV-1", status: "partial", cases: ["curl-pipe-sh"] }]), ids)).toContain("OV-1: partial needs a note saying what is missing");
    expect(checkFramework(tiny([{ ...ctl, id: "OV-2", status: "not_covered" }]), ids)).toContain("OV-2: not covered needs a note saying what is missing");
  });
  it("refuses not covered that cites evidence", () => {
    expect(checkFramework(tiny([{ ...ctl, id: "OV-2", status: "not_covered", cases: ["curl-pipe-sh"], note: "x" }]), ids)).toContain("OV-2: not covered cites no features, cases, or tests");
  });
  it("refuses a drill case that is not in the corpus, and a test file that is missing", () => {
    const p = checkFramework(tiny([{ ...ctl, id: "OV-5", status: "covered", cases: ["no-such-case"], tests: ["packages/core/test/no-such.test.ts"] }]), ids, { testExists });
    expect(p).toEqual(["OV-5: drill case no-such-case is not in the corpus", "OV-5: test packages/core/test/no-such.test.ts does not exist"]);
  });
  it("refuses duplicate ids, unknown statuses, and malformed ids", () => {
    const p = checkFramework(tiny([
      { ...ctl, id: "OV-5", status: "covered", cases: ["curl-pipe-sh"] },
      { ...ctl, id: "OV-5", status: "covered", cases: ["curl-pipe-sh"] },
      { ...ctl, id: "ov5", status: "yes" as never },
    ]), ids);
    expect(p).toEqual(["OV-5: duplicate id", "ov5: id must be a short code in capitals (OV-5, L7-3, AIS-01, I&S-06), a hyphen, and a number, or an ATT&CK technique id", "ov5: status must be covered, partial, not_covered, or not_command_observable"]);
  });
  it("accepts ATT&CK technique ids, and checks the not command-observable, gap, and pressure rules", () => {
    expect(checkFramework(tiny([{ ...ctl, id: "T1003.001", status: "not_command_observable", note: "hardware" }]), ids)).toEqual([]);
    expect(checkFramework(tiny([{ ...ctl, id: "T1200", status: "not_command_observable" }]), ids)).toContain("T1200: not command-observable needs a note saying what is missing");
    expect(checkFramework(tiny([{ ...ctl, id: "T1200", status: "not_command_observable", note: "x", cases: ["curl-pipe-sh"] }]), ids)).toContain("T1200: not command-observable cites no features, cases, tests, or gaps");
    expect(checkFramework(tiny([{ ...ctl, id: "T1105", status: "covered", cases: ["curl-pipe-sh"], gaps: ["curl-pipe-sh"] }]), ids)).toContain("T1105: covered has no gaps; a gap makes it partial");
    expect(checkFramework(tiny([{ ...ctl, id: "T1105", status: "covered", cases: ["curl-pipe-sh"], pressure: 5 }]), ids)).toContain("T1105: only partial and not covered are pressure points");
    expect(checkFramework(tiny([{ ...ctl, id: "T1105", status: "not_covered", gaps: ["no-such-case"], note: "x" }]), ids)).toContain("T1105: drill case no-such-case is not in the corpus");
    expect(checkFramework(tiny([{ ...ctl, id: "T1105", status: "not_covered", gaps: ["curl-pipe-sh"], note: "x" }]), ids)).toEqual([]);
    expect(checkFramework(tiny([{ ...ctl, id: "T105", status: "covered", cases: ["curl-pipe-sh"] }]), ids)[0]).toMatch(/id must be/);
  });
  it("refuses words that claim more than a test record can show", () => {
    for (const w of ["compliant", "certified", "tamper-proof", "100%", "catch rate", "all caught"]) {
      const p = checkFramework(tiny([{ ...ctl, id: "OV-5", status: "covered", cases: ["curl-pipe-sh"], note: `burgee is ${w} here` }]), ids);
      expect(p[0], w).toMatch(/claims more than a test record can show/);
    }
  });
});

describe("runFramework and the record", () => {
  it("a cited drill case that fails turns the record into a MISS", () => {
    const r = runFramework(acsc, report(["curl-pipe-sh"]), { testExists });
    expect(r.ok).toBe(false);
    const ov5 = r.controls.find((c) => c.id === "OV-5")!;
    expect(ov5.ok).toBe(false);
    expect(ov5.evidence).toContainEqual({ id: "curl-pipe-sh", ok: false });
    const text = formatFrameworkRecord(r);
    expect(text).toContain("MISS covered");
    expect(text).toContain("curl-pipe-sh MISSED");
    expect(text.trimEnd().split("\n").at(-1)).toBe("Result: MISS. See the lines marked MISS or PROBLEM above.");
  });
  it("a failing case nobody cites still fails the record, through the drill", () => {
    const uncited = corpus.map((c) => c.id).find((id) => !acsc.controls.some((c) => c.cases?.includes(id)))!;
    expect(uncited).toBeTruthy();
    const r = runFramework(acsc, report([uncited]), { testExists });
    expect(r.controls.every((c) => c.ok)).toBe(true);
    expect(r.ok).toBe(false);
  });
  it("is the same text every run", () => {
    expect(formatFrameworkRecord(runFramework(acsc, report(), { testExists }))).toBe(formatFrameworkRecord(runFramework(acsc, report(), { testExists })));
  });
  it("says what it is and what it is not, and lists every not-covered practice with its reason", () => {
    const text = formatFrameworkRecord(runFramework(acsc, report(), { testExists }));
    expect(text).toContain("This is burgee's own mapping of that guidance");
    expect(text).toContain("It is a test record, not a compliance claim, a certification, or an endorsement.");
    expect(text).toContain("Record: 126 practices: covered 17, partial 79, not covered 30.");
    for (const c of acsc.controls.filter((x) => x.status === "not_covered")) expect(text).toMatch(new RegExp(`not covered  ${c.id} [^\\n]*\\n {24}Missing: `));
    expect(text).not.toMatch(/\b(compliant|certified|tamper-proof|catch rate|100%)/i);
  });
  it("ranks pressure points: not covered first, then by pressure, then by id; a gap that fails is a MISS", () => {
    const fw = tiny([
      { ...ctl, id: "T1001", status: "partial", features: ["f"], gaps: ["curl-pipe-sh"], pressure: 90, note: "x" },
      { ...ctl, id: "T1002", status: "not_covered", gaps: ["curl-pipe-sh"], pressure: 10, note: "x" },
      { ...ctl, id: "T1003", status: "not_covered", gaps: ["curl-pipe-sh"], pressure: 20, note: "x" },
      { ...ctl, id: "T1004", status: "covered", cases: ["curl-pipe-sh"] },
      { ...ctl, id: "T1005", status: "not_command_observable", note: "x" },
    ]);
    const r = runFramework(fw, report());
    expect(r.pressure.map((c) => c.id)).toEqual(["T1003", "T1002", "T1001"]);
    expect(r.counts).toEqual({ total: 5, covered: 1, partial: 1, not_covered: 2, not_command_observable: 1 });
    const text = formatFrameworkRecord(r);
    expect(text).toContain("Pressure points: 3 entries");
    expect(text).toMatch(/ {2}1\. not covered {13}T1003 /);
    expect(text).toContain("Pressure point pinned by: curl-pipe-sh passed");
    expect(text).toContain("not command-observable 1.");
    expect(runFramework(fw, report(["curl-pipe-sh"])).ok).toBe(false);
  });
  it("leaves the pressure points section out when a map ranks none (the ACSC map)", () => {
    expect(formatFrameworkRecord(runFramework(acsc, report(), { testExists }))).not.toContain("Pressure points");
  });
  it("prints tests and features only with --verbose", () => {
    const r = runFramework(acsc, report(), { testExists });
    expect(formatFrameworkRecord(r)).not.toContain("Tests: ");
    expect(formatFrameworkRecord(r, { verbose: true })).toContain("Tests: packages/core/test/purity.test.ts");
  });
});
