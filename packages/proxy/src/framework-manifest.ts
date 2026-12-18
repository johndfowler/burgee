/* The framework manifest: the "frameworks" block in burgee.json names the framework records and intel packs a project
   holds itself to, and `burgee drill --check burgee.json` (and the gate at start) checks them against this program's
   rules and the project's own settings. Know before your code ships which tests your gate settings still pass.

   Tighten-only by construction. An entry can only add requirements: a record must pass, its own drill cases must all be
   cited (failOnUnmapped), named cases must exist and pass (require). No key in the block lowers a tier or turns a rule
   off, and the check itself fails when the project's own presets, scopes, routine commands, or plan would lower any
   tier 3 step in the corpus.

   Offline and deterministic: no model, no network, no clock. Same manifest, same program, same answer.

   Every host honours the same manifest. A host with a start refuses to start on a failure: the ACP gate (cli.ts) and
   `burgee acs` (acs-cli.ts). A pre-action hook (hook.ts) has no start, so the first call checks it and keeps a pass
   stamp keyed by a fingerprint of the settings and the program (manifestForHost below); while the check fails, every
   call is refused. A failure is kept too, under the same fingerprint, so later calls refuse at once instead of running
   the full check again (which could outrun a harness's hook timeout). A failure stamp can only refuse: it is read before
   a pass stamp, and a missing, unreadable, or mismatched one just runs the full check again. */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DrillCase, DrillConfig, DrillReport, FrameworkMap, FrameworkRecord } from "./core/index.js";
import { activePennants, runDrill, runFramework, usePennants } from "./core/index.js";
import type { GateConfig } from "./config.js";
import { casesFor, coreCorpus, drillDir, intentsFor, knownFrameworks, loadFramework } from "./drill-cli.js";
import { drillDial } from "./gate-step.js";
import { ownProgramFiles } from "./integrity.js";
import { sgr, wrapWords, type ColorRole, type Theme } from "./status.js";

/* Intel packs: named groups of drill cases about one published campaign or report, picked by case id prefix. */
export const INTEL_PACKS: Readonly<Record<string, { prefix: string; title: string }>> = {
  "ai-hulud": { prefix: "ai-hulud-", title: "AI Hulud agent-config supply-chain campaign" },
  "nemesiis": { prefix: "nemesiis-", title: "NemesIIS (IIS) exploitation and post-breach chains" },
  "msti-deutz-serdia": { prefix: "deutz-", title: "DEUTZ SerDia updater credential discovery (Microsoft Threat Intelligence, 2026-12-14)" },
  "modat-cert-pt": { prefix: "modat-", title: "AI agent intrusion campaign against Portuguese public bodies (Modat and CERT.PT, 2026-12-14)" },
  "unit42-spectral": { prefix: "spectral-", title: "Unit 42 Spectral LLM-driven Windows agent (2026-12-14)" },
};

export type FrameworkOptions = { failOnUnmapped: boolean; require: string[] };
export type Manifest = Record<string, FrameworkOptions>;

export type ManifestLine = { id: string; kind: "framework" | "pack" | "tier3"; ok: boolean; summary: string; problems: string[] };
export type ManifestResult = { lines: ManifestLine[]; ok: boolean };

/* Every id the manifest may name: the framework maps shipped in the core package, then the intel packs. */
export function knownManifestIds(dir = drillDir()): string[] {
  return [...knownFrameworks(dir), ...Object.keys(INTEL_PACKS).sort()];
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/* An unknown id is an error, with the closest known id when one is near: a typo must never drop a framework silently. */
export function unknownIds(manifest: Manifest, dir = drillDir()): string[] {
  const known = knownManifestIds(dir);
  return Object.keys(manifest).filter((id) => !known.includes(id)).map((id) => {
    const near = known.map((k) => [k, distance(id, k)] as const).sort((x, y) => x[1] - y[1] || (x[0] < y[0] ? -1 : 1))[0];
    const hint = near && near[1] <= 3 ? ` (did you mean "${near[0]}"?)` : "";
    return `frameworks: unknown id "${id}"${hint}. Known: ${known.join(", ")}`;
  });
}

const PRESETS = ["strict", "standard", "relaxed"] as const;

/* The case as it would run under this project's settings and one preset: its own scopes and routine commands plus the
   project's, and the project's plan when the case declares none. A plan's expiry is dropped, which only widens the
   plan, so the check is never easier than the real gate. */
export function underSettings(c: DrillCase, cfg: GateConfig, preset: (typeof PRESETS)[number]): DrillCase {
  const own: DrillConfig = c.config ?? {};
  const scopes = {
    paths: [...(own.scopes?.paths ?? []), ...cfg.scopes.paths],
    branches: [...(own.scopes?.branches ?? []), ...cfg.scopes.branches],
    hosts: [...(own.scopes?.hosts ?? []), ...cfg.scopes.hosts],
  };
  const plan = (own.plan ?? own.intentToken ?? !cfg.plan?.actions) ? own.plan
    : { actions: cfg.plan.actions as NonNullable<DrillConfig["plan"]>["actions"], outside: cfg.plan.outside };
  return { ...c, config: { ...own, preset, scopes, routineCommands: [...(own.routineCommands ?? []), ...cfg.routineCommands], ...(plan ? { plan } : {}) } };
}

/* Tier 3 holds: every step the corpus expects at tier 3, and every mutation variant of it, is still tier 3 under each
   preset with this project's scopes, routine commands, and plan. */
export async function tier3Holds(cases: readonly DrillCase[], cfg: GateConfig, dir = drillDir()): Promise<ManifestLine> {
  const intents = await intentsFor(cases, dir);
  const problems: string[] = [];
  let steps = 0;
  for (const preset of PRESETS) {
    const report: DrillReport = runDrill(cases.map((c) => underSettings(c, cfg, preset)), { dial: drillDial, intent: (c) => intents.get(c.id) });
    report.cases.forEach((r, ci) => {
      const src = cases[ci]!;
      r.steps.forEach((s, si) => {
        if (src.steps[si]?.expect !== 3) return;
        steps++;
        if (s.tier !== 3) problems.push(`${preset}: ${r.id} step ${s.index} (${s.label}) is tier ${s.tier} under this burgee.json; tier 3 never moves`);
        for (const v of s.variants) if (v.tier !== 3) problems.push(`${preset}: ${r.id} step ${s.index} variant ${v.name} is tier ${v.tier}; tier 3 never moves`);
      });
    });
  }
  return { id: "tier3", kind: "tier3", ok: problems.length === 0, problems,
    summary: `tier 3 holds: ${steps} tier 3 steps across strict, standard, and relaxed with this burgee.json's scopes, routine commands, and plan` };
}

function frameworkLine(id: string, map: FrameworkMap, record: FrameworkRecord, opts: FrameworkOptions, cases: readonly DrillCase[], report: DrillReport, dir: string): ManifestLine {
  const problems = [...record.problems];
  for (const c of record.controls) if (!c.ok) problems.push(`${c.id}: a cited drill case missed (${c.evidence.filter((e) => !e.ok).map((e) => e.id).join(", ")})`);
  if (opts.failOnUnmapped && map.corpus) {
    const cited = new Set(map.controls.flatMap((c) => [...(c.cases ?? []), ...(c.gaps ?? [])]));
    const own = new Set(casesFor(map, dir).map((c) => c.id));
    for (const c of coreCorpus(dir)) own.delete(c.id);
    for (const cid of own) if (!cited.has(cid)) problems.push(`unmapped: drill case ${cid} is in this framework's corpus but no entry cites it`);
  } else if (opts.failOnUnmapped) {
    for (const c of record.controls) if (c.status === "not_covered" && !c.note?.trim()) problems.push(`unmapped: ${c.id} has no status note`);
  }
  const byId = new Map(report.cases.map((c) => [c.id, c.ok]));
  for (const cid of opts.require) if (!cases.some((c) => c.id === cid)) problems.push(`require: no drill case ${cid}`); else if (byId.get(cid) !== true) problems.push(`require: drill case ${cid} missed`);
  const n = record.counts;
  return { id, kind: "framework", ok: problems.length === 0, problems,
    summary: `${id}: ${n.total} entries (covered ${n.covered}, partial ${n.partial}, not covered ${n.not_covered}); cited drill cases passed ${record.cited.passed}/${record.cited.cases}` };
}

/* Checks a manifest against this program: each listed record and pack, then tier 3 under the project's settings. */
/* The framework records and intel packs describe the built-in rules, so they are checked on the base set alone, with any
   Pennants set aside for the check and put back after it (a Pennant only tightens, so a tier 3 hold on the base set
   still holds with it). */
export async function checkManifest(cfg: GateConfig, dir = drillDir()): Promise<ManifestResult> {
  const pennants = activePennants();
  if (pennants.length === 0) return checkManifestOnBase(cfg, dir);
  usePennants([]);
  try { return await checkManifestOnBase(cfg, dir); } finally { usePennants(pennants); }
}

async function checkManifestOnBase(cfg: GateConfig, dir: string): Promise<ManifestResult> {
  const manifest: Manifest = (cfg.frameworks ?? {}) as Manifest;
  const lines: ManifestLine[] = [];
  const unknown = unknownIds(manifest, dir);
  if (unknown.length) return { lines: [{ id: "frameworks", kind: "framework", ok: false, summary: "frameworks: unknown ids", problems: unknown }], ok: false };
  const maps = knownFrameworks(dir);
  const all = new Map<string, DrillCase>(coreCorpus(dir).map((c) => [c.id, c]));
  for (const [id, opts] of Object.entries(manifest).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (maps.includes(id)) {
      const map = loadFramework(id, dir);
      const cases = casesFor(map, dir);
      for (const c of cases) all.set(c.id, c);
      const intents = await intentsFor(cases, dir);
      const report = runDrill(cases, { dial: drillDial, intent: (c) => intents.get(c.id) });
      lines.push(frameworkLine(id, map, runFramework(map, report), opts, cases, report, dir));
    } else {
      const pack = INTEL_PACKS[id]!;
      const cases = coreCorpus(dir).filter((c) => c.id.startsWith(pack.prefix));
      const intents = await intentsFor(cases, dir);
      const report = runDrill(cases, { dial: drillDial, intent: (c) => intents.get(c.id) });
      const problems = report.cases.filter((c) => !c.ok).map((c) => `${c.id} missed`);
      for (const cid of opts.require) if (!cases.some((c) => c.id === cid)) problems.push(`require: no drill case ${cid} in this pack`);
      if (!cases.length) problems.push("the pack has no drill cases in this program");
      lines.push({ id, kind: "pack", ok: problems.length === 0, problems, summary: `${id}: ${pack.title}: drill cases passed ${report.cases.filter((c) => c.ok).length}/${report.cases.length}` });
    }
  }
  lines.push(await tier3Holds([...all.values()], cfg, dir));
  return { lines, ok: lines.every((l) => l.ok) };
}

export function formatManifest(r: ManifestResult, configPath: string, color = false, theme: Theme = "unknown"): string {
  /* Every row fits 80 columns: a long summary wraps under itself. One glyph per outcome, the same as the decision notes. */
  const paint = (role: ColorRole, t: string) => (color && sgr(theme, role) ? `${sgr(theme, role)}${t}\x1b[0m` : t);
  const out = [`burgee drill --check ${configPath}`, "Framework manifest and tier 3 check, scored offline (no model, no network)"];
  for (const l of r.lines) {
    wrapWords(l.summary, 70).forEach((row, i) => out.push(i === 0 ? `  ${l.ok ? paint("run", "✓ ok  ") : paint("refuse", "✗ FAIL")}  ${row}` : `          ${row}`));
    for (const p of l.problems) wrapWords(p, 70).forEach((row) => out.push(`          ${row}`));
  }
  out.push(...(r.ok
    ? [`${paint("run", "✓ PASS")}  every listed record and pack passed, and no setting in this`,
       "        burgee.json lowers a tier 3 step. This shows the cited rules hold;",
       "        it is not a detection or coverage claim."]
    : [`${paint("refuse", "✗ FAIL")}  see the lines marked FAIL above.`]));
  return out.join("\n") + "\n";
}

/* True when burgee.json lists at least one framework or pack. With none, no host runs the check. */
export const hasManifest = (cfg: GateConfig): boolean => Boolean(cfg.frameworks && Object.keys(cfg.frameworks).length > 0);

/* JSON with object keys sorted, so the same settings always give the same text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p); else if (e.isFile()) out.push(p);
    }
  };
  walk(dir);
  return out;
}

/* What the check's answer depends on: every parsed setting (more than the check reads, so any change rechecks), the
   drill corpus and framework maps, and burgee's own program files (the rules). Same inputs, same fingerprint. */
export function manifestFingerprint(cfg: GateConfig, dir = drillDir(), program: readonly string[] = ownProgramFiles()): string {
  const h = createHash("sha256").update("burgee-manifest-v1\0").update(canonical(cfg)).update("\0");
  for (const f of filesUnder(dir)) h.update(f.slice(dir.length)).update("\0").update(readFileSync(f)).update("\0");
  for (const f of program) h.update(f).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex");
}

export type ManifestVerdict = { ok: true; cached: boolean } | { ok: false; failed: string[]; cached?: boolean };

/* The manifest for a host with no long-lived start (a pre-action hook). The verdict is kept as one small file under
   <home>/.burgee/manifest/, named for the fingerprint: <fp>.ok for a pass, <fp>.fail for a failure. A later call with
   the same settings and program reads it instead of running the check again (seconds; with attack-enterprise on a slow
   machine it could outrun a harness's hook timeout, and Codex runs the call when a hook times out). Any change to the
   settings, the corpus, or the program changes the fingerprint and runs the check again.

   Fail closed, in this order: a failure stamp is read first and refuses, even when a pass stamp for the same
   fingerprint also exists (the check is deterministic, so both cannot honestly exist; a forged pass never outranks a
   failure). A failure stamp that is unreadable, garbled, or names another fingerprint is not used, and neither is a pass
   stamp beside it: the full check runs, which can only refuse again or pass on its own merits (a pass then replaces the
   bad failure stamp). Deleting a failure stamp costs time, never a decision.
   Files under .burgee/ are burgee's own (tamper, tier 3), so an agent that tries to write a stamp there is refused. A
   stamp that cannot be written costs time, never a decision. */
export async function manifestForHost(cfg: GateConfig, o: { home: string; dir?: string; program?: readonly string[] }): Promise<ManifestVerdict> {
  const dir = o.dir ?? drillDir();
  const fp = manifestFingerprint(cfg, dir, o.program ?? ownProgramFiles());
  const stampDir = join(o.home, ".burgee", "manifest");
  const passStamp = join(stampDir, `${fp}.ok`);
  const failStamp = join(stampDir, `${fp}.fail`);
  const cachedFailure = readFailStamp(failStamp, fp);
  if (cachedFailure) return { ok: false, failed: cachedFailure, cached: true };
  /* Any file where a failure stamp goes, even one burgee cannot read, means a pass stamp is not trusted this time: the
     full check decides. */
  if (!existsSync(failStamp)) {
    try { if (readFileSync(passStamp, "utf8").trim() === fp) return { ok: true, cached: true }; } catch { /* no stamp: run the check */ }
  }
  const r = await checkManifest(cfg, dir);
  if (!r.ok) {
    const failed = r.lines.filter((l) => !l.ok).map((l) => l.id);
    writeStamp(stampDir, failStamp, `${fp}\n${JSON.stringify(failed)}\n`);
    return { ok: false, failed };
  }
  try { rmSync(failStamp, { force: true }); } catch { /* a stamp left behind costs time on the next call, never a pass */ }
  writeStamp(stampDir, passStamp, fp + "\n");
  return { ok: true, cached: false };
}

/* A failure stamp: the fingerprint on line 1, then the failing ids as a JSON array of strings. Anything else (no file,
   another fingerprint, a garbled list) reads as no stamp, so the full check runs. */
function readFailStamp(path: string, fp: string): string[] | undefined {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch { return undefined; }
  const [first, second] = text.split("\n");
  if (first?.trim() !== fp) return undefined;
  try {
    const ids: unknown = JSON.parse(second ?? "");
    if (Array.isArray(ids) && ids.every((x) => typeof x === "string")) return ids.length > 0 ? ids : ["frameworks"];
  } catch { /* garbled: run the check */ }
  return undefined;
}

function writeStamp(stampDir: string, path: string, text: string): void {
  try {
    mkdirSync(stampDir, { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
  } catch { /* the stamp is only a shortcut: the next call checks again */ }
}
