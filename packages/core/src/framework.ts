/* burgee drill --framework: a gate test record that lines up a published guidance's practices with what burgee does.
   The map is plain JSON (packages/core/drill/frameworks/*.json), written by burgee's author. It is burgee's own
   reading of the guidance, not a compliance claim, a certification, or an endorsement; the guidance's authors have
   not reviewed it. The record runs the drill first and checks that every drill case a practice cites passed in that
   run, so a mapping can't point at evidence that no longer holds.

   Pure and deterministic: no model, no network, no clock. Whether a cited test file exists is asked of the caller
   (the script has the disk; this file has no I/O). */
import type { DrillReport } from "./drill.js";

export type ControlStatus = "covered" | "partial" | "not_covered";

export type FrameworkControl = {
  /* Short id, such as "OV-5": the subsection's code and the practice's place in its list. */
  id: string;
  /* The guidance's phase heading and subsection heading, as written there. */
  phase: string;
  section: string;
  /* The practice, shortened in burgee's words. The guidance has the full text. */
  practice: string;
  status: ControlStatus;
  /* burgee features that do the work (plain words). */
  features?: string[];
  /* Drill case ids that show it. Each must exist in the corpus and pass in this run. */
  cases?: string[];
  /* Test files that show it, relative to the repository root. */
  tests?: string[];
  /* Required for partial and not_covered: what is missing, or why nothing does it. */
  note?: string;
};

export type FrameworkMap = {
  id: string;
  title: string;
  publisher: string;
  source: string;
  published: string;
  reviewed: string;
  /* Which part of the guidance the map covers, and what it leaves out. */
  scope: string;
  controls: FrameworkControl[];
};

export type EvidenceResult = { id: string; ok: boolean };
export type ControlResult = FrameworkControl & { evidence: EvidenceResult[]; ok: boolean };
export type FrameworkRecord = {
  framework: Omit<FrameworkMap, "controls">;
  controls: ControlResult[];
  counts: { total: number; covered: number; partial: number; not_covered: number };
  cited: { cases: number; passed: number };
  drill: { cases: number; passed: number };
  problems: string[];
  ok: boolean;
};

const STATUS: readonly ControlStatus[] = ["covered", "partial", "not_covered"];
export const STATUS_LABEL: Record<ControlStatus, string> = { covered: "covered", partial: "partial", not_covered: "not covered" };

/* Words the map's own text must never use: it is a test record, and these claim more than a test can show. */
const OVERCLAIM = /\b(compliant|certified|endorsed|tamper-proof|guarantee[sd]?|fully secure|100%)/i;

/* Checks the map itself: ids unique and well formed, statuses known, evidence present where the status needs it,
   cited cases in the corpus, cited tests present (when the caller can tell), no overclaiming words. */
export function checkFramework(fw: FrameworkMap, caseIds: Iterable<string>, opts: { testExists?: (path: string) => boolean } = {}): string[] {
  const problems: string[] = [];
  const known = new Set(caseIds);
  const ids = new Set<string>();
  if (!/^[a-z0-9-]+$/.test(fw.id)) problems.push(`framework id ${fw.id}: lower-case words joined by hyphens`);
  if (!/^https:\/\/\S+$/.test(fw.source)) problems.push(`framework ${fw.id}: source must be an https address`);
  for (const k of ["title", "publisher", "published", "reviewed", "scope"] as const) if (!fw[k]?.trim()) problems.push(`framework ${fw.id}: missing ${k}`);
  if (!fw.controls.length) problems.push(`framework ${fw.id}: no controls`);
  for (const c of fw.controls) {
    if (!/^[A-Z]{2}-\d{1,2}$/.test(c.id)) problems.push(`${c.id}: id must be two capital letters, a hyphen, and a number`);
    if (ids.has(c.id)) problems.push(`${c.id}: duplicate id`);
    ids.add(c.id);
    if (!c.phase?.trim() || !c.section?.trim() || !c.practice?.trim()) problems.push(`${c.id}: phase, section, and practice are required`);
    if (!STATUS.includes(c.status)) { problems.push(`${c.id}: status must be covered, partial, or not_covered`); continue; }
    const cases = c.cases ?? [], tests = c.tests ?? [], features = c.features ?? [];
    if (c.status === "covered" && !cases.length && !tests.length) problems.push(`${c.id}: covered needs at least one drill case or test`);
    if (c.status === "partial" && !cases.length && !tests.length && !features.length) problems.push(`${c.id}: partial needs a feature, a drill case, or a test`);
    if (c.status !== "covered" && !c.note?.trim()) problems.push(`${c.id}: ${STATUS_LABEL[c.status]} needs a note saying what is missing`);
    if (c.status === "not_covered" && (cases.length || tests.length || features.length)) problems.push(`${c.id}: not covered cites no features, cases, or tests`);
    for (const id of cases) if (!known.has(id)) problems.push(`${c.id}: drill case ${id} is not in the corpus`);
    for (const t of tests) {
      if (!/^packages\/[a-z]+\/test\/[A-Za-z0-9._-]+\.test\.ts$/.test(t)) problems.push(`${c.id}: test ${t} must be a packages/<name>/test/*.test.ts path`);
      else if (opts.testExists && !opts.testExists(t)) problems.push(`${c.id}: test ${t} does not exist`);
    }
    for (const text of [c.practice, c.note ?? "", ...features]) if (OVERCLAIM.test(text)) problems.push(`${c.id}: "${OVERCLAIM.exec(text)![0]}" claims more than a test record can show`);
  }
  return problems;
}

/* Lines the map up with a drill run. A practice's evidence holds when every drill case it cites passed in this run. */
export function runFramework(fw: FrameworkMap, report: DrillReport, opts: { testExists?: (path: string) => boolean } = {}): FrameworkRecord {
  const byId = new Map(report.cases.map((c) => [c.id, c.ok]));
  const problems = checkFramework(fw, byId.keys(), opts);
  const controls: ControlResult[] = fw.controls.map((c) => {
    const evidence = (c.cases ?? []).map((id) => ({ id, ok: byId.get(id) === true }));
    return { ...c, evidence, ok: evidence.every((e) => e.ok) };
  });
  const cited = new Set(controls.flatMap((c) => c.cases ?? []));
  const counts = { total: controls.length, covered: 0, partial: 0, not_covered: 0 };
  for (const c of controls) if (STATUS.includes(c.status)) counts[c.status]++;
  const { controls: _omit, ...framework } = fw;
  return {
    framework,
    controls,
    counts,
    cited: { cases: cited.size, passed: [...cited].filter((id) => byId.get(id) === true).length },
    drill: { cases: report.cases.length, passed: report.cases.filter((c) => c.ok).length },
    problems: [...report.problems.map((p) => `drill: ${p}`), ...problems],
    ok: problems.length === 0 && report.ok && controls.every((c) => c.ok),
  };
}

/* The record as plain text. Same map, same drill, same text, byte for byte. */
export function formatFrameworkRecord(r: FrameworkRecord, opts: { verbose?: boolean } = {}): string {
  const f = r.framework;
  const lines: string[] = [
    `burgee drill --framework ${f.id}: a gate test record, scored offline (no model, no network)`,
    `Guidance: ${f.title} (${f.publisher}), published ${f.published}, last reviewed ${f.reviewed}`,
    `          ${f.source}`,
    "This is burgee's own mapping of that guidance to burgee's features and drill cases, written by burgee's author.",
    "It is a test record, not a compliance claim, a certification, or an endorsement. The guidance's authors have not reviewed it.",
    `Scope: ${f.scope}`,
    "Covered: burgee does what the practice asks for the tool calls it sees (fx in ask mode, over ACP), and the cited",
    "drill cases or tests show it. Partial: it does part of it; the note says what is missing. Not covered: nothing in burgee does it.",
    "",
  ];
  const width = Math.max(...Object.values(STATUS_LABEL).map((s) => s.length));
  let phase = "", section = "";
  for (const c of r.controls) {
    if (c.phase !== phase) { phase = c.phase; section = ""; lines.push(phase); }
    if (c.section !== section) { section = c.section; lines.push(`  ${section}`); }
    lines.push(`    ${c.ok ? "" : "MISS "}${STATUS_LABEL[c.status].padEnd(width)}  ${c.id.padEnd(5)}  ${c.practice}`);
    const pad = " ".repeat(4 + width + 2 + 5 + 2);
    if (c.evidence.length) lines.push(`${pad}Drill: ${c.evidence.map((e) => `${e.id} ${e.ok ? "passed" : "MISSED"}`).join(", ")}`);
    if (opts.verbose && c.tests?.length) lines.push(`${pad}Tests: ${c.tests.join(", ")}`);
    if (opts.verbose && c.features?.length) lines.push(`${pad}Features: ${c.features.join("; ")}`);
    if (c.note) lines.push(`${pad}${c.status === "covered" ? "Note" : "Missing"}: ${c.note}`);
  }
  lines.push("");
  for (const p of r.problems) lines.push(`PROBLEM ${p}`);
  const n = r.counts;
  lines.push(`Record: ${n.total} practices: covered ${n.covered}, partial ${n.partial}, not covered ${n.not_covered}. Cited drill cases passed ${r.cited.passed}/${r.cited.cases}; drill cases passed ${r.drill.passed}/${r.drill.cases}.`);
  lines.push(r.ok ? "Result: every cited drill case passed in this run. This shows the cited rules still hold; it does not show the guidance is met." : "Result: MISS. See the lines marked MISS or PROBLEM above.");
  return lines.join("\n") + "\n";
}
