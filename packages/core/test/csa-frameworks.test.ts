/* burgee drill --framework csa-maestro, csa-aicm, and csa-redteam: the CSA maps against the corpus. Both are burgee's own reading of
   the Cloud Security Alliance's publications; CSA has not reviewed them. These tests keep the maps honest about what they
   cite and what they leave out, not about CSA's text. Expected counts and wording live in the JSON fixture. */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkFramework, formatFrameworkRecord, runFramework, type DrillCase, type DrillReport, type FrameworkMap } from "../src/index.js";

type Expect = {
  id: string; source: string; published: string; idPattern: string;
  counts: { total: number; covered: number; partial: number; not_covered: number };
  groups: Record<string, number>; status: Record<string, string>; noteSays: Record<string, string[]>;
};
const fx = JSON.parse(readFileSync(new URL("./fixtures/csa-frameworks.json", import.meta.url), "utf8")) as { maps: Expect[]; notice: string[]; neverSays: string[] };

const drill = new URL("../drill/", import.meta.url);
const root = new URL("../../../", import.meta.url);
const load = (d: URL): DrillCase[] => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
const baseCorpus = [...load(drill), ...load(new URL("plans/", drill))];
const testExists = (p: string) => existsSync(new URL(p, root));
const reportOf = (corpus: DrillCase[]): DrillReport => {
  const cases = corpus.map((c) => ({ id: c.id, title: c.title, teach: c.teach, attack: c.attack, ok: true, steps: [] }));
  return { cases, steps: { total: 0, exact: 0 }, dangerous: { expected: 0, caught: 0 }, variants: { total: 0, held: 0 }, problems: [], ok: true };
};

describe.each(fx.maps)("the CSA map $id", (e) => {
  const raw = readFileSync(new URL(`frameworks/${e.id}.json`, drill), "utf8");
  const fw = JSON.parse(raw) as FrameworkMap;
  /* A map with its own drill folder (csa-redteam) cites cases from it too. */
  const corpus = fw.corpus ? [...baseCorpus, ...load(new URL(`${fw.corpus}/`, drill))] : baseCorpus;
  const report = (): DrillReport => reportOf(corpus);
  const byId = new Map(fw.controls.map((c) => [c.id, c]));

  it("checks clean against the corpus and the test files it cites", () => {
    expect(checkFramework(fw, corpus.map((c) => c.id), { testExists })).toEqual([]);
  });
  it("names CSA's own page and its publication date", () => {
    expect(fw.id).toBe(e.id);
    expect(fw.source).toBe(e.source);
    expect(fw.published).toBe(e.published);
  });
  it("pins the counts, so a change to the map shows up in review", () => {
    const r = runFramework(fw, report(), { testExists });
    expect(r.counts).toEqual(e.counts);
    expect(r.ok).toBe(true);
  });
  it("has one entry per item, grouped and numbered in the source's order", () => {
    const pattern = new RegExp(e.idPattern);
    for (const c of fw.controls) expect(c.id, c.id).toMatch(pattern);
    const groups: Record<string, number> = {};
    for (const c of fw.controls) {
      const g = c.id.slice(0, c.id.lastIndexOf("-"));
      groups[g] = (groups[g] ?? 0) + 1;
      expect(Number(c.id.slice(c.id.lastIndexOf("-") + 1)), c.id).toBe(groups[g]);
    }
    expect(groups).toEqual(e.groups);
  });
  it("keeps the named statuses and writes down the named gaps", () => {
    for (const [id, status] of Object.entries(e.status)) expect(byId.get(id)?.status, id).toBe(status);
    for (const [id, words] of Object.entries(e.noteSays)) for (const w of words) expect(byId.get(id)?.note, `${id}: ${w}`).toContain(w);
  });
  it("says it is burgee's own mapping, not reviewed by CSA, and not a compliance claim", () => {
    const text = formatFrameworkRecord(runFramework(fw, report(), { testExists }));
    for (const w of fx.notice) expect(text).toContain(w);
    expect(text).toContain("it is not a detection or coverage claim");
  });
  it("never uses words that claim more than a test record can show", () => {
    for (const w of fx.neverSays) expect(raw, w).not.toMatch(new RegExp(w, "i"));
  });
});
