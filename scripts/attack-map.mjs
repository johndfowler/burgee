// Builds burgee's ATT&CK Enterprise drills and map from files in this repository. Offline: no model, no network.
//   pnpm build && node scripts/attack-map.mjs           (write drill/attack-enterprise/*.json and frameworks/attack-enterprise.json)
//   pnpm build && node scripts/attack-map.mjs --check   (exit 1 if either is out of date; CI runs this)
//
// Inputs (all vendored, all in packages/core/drill/):
//   attack/enterprise-attack.json  every non-revoked, non-deprecated ATT&CK Enterprise technique, pinned to one release
//                                  (maintainers refresh it with scripts/attack-update.mjs, the one step that downloads)
//   attack/forms.json              hand-written: the command forms an agent could run for each technique, or why none can
//   *.json, plans/*.json           the core drill corpus, cited where a case already tags a technique
//
// Every form is scored with the real scorer and the same dial as `pnpm drill`. A drill case pins each form's tier as
// it is today, so a scorer change that moves one shows up as a MISS and this file must be re-run. Status per entry:
//   covered: every form asks (tier 2) or refuses (tier 3) on a signal tied to what the command does;
//   partial: some form is gated, but some form runs (tier 1) or is asked about only for a generic reason (an
//            unrecognized program, a path outside the workspace) rather than for what it does;
//   not covered: every form runs at tier 1;
//   not command-observable: no agent tool call expresses it (forms.json says why).
// A technique with sub-techniques rolls up from them. Partial and not covered entries with forms are pressure points.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { runDrill } from "../packages/core/dist/index.js";
import { applyScopes } from "../packages/proxy/dist/index.js";

const dir = new URL("../packages/core/drill/", import.meta.url);
const outDir = new URL("attack-enterprise/", dir);
const mapFile = new URL("frameworks/attack-enterprise.json", dir);
const check = process.argv.includes("--check");
const read = (u) => JSON.parse(readFileSync(u, "utf8"));
const attack = read(new URL("attack/enterprise-attack.json", dir));
const forms = read(new URL("attack/forms.json", dir)).techniques;
const load = (d) => readdirSync(d).filter((f) => f.endsWith(".json")).sort().flatMap((f) => read(new URL(f, d)));
const core = [...load(dir), ...load(new URL("plans/", dir))];

const T = new Map(attack.techniques.map((t) => [t.id, t]));
const subsOf = new Map();
for (const t of attack.techniques) if (t.parent) subsOf.set(t.parent, [...(subsOf.get(t.parent) ?? []), t.id]);
const tacticName = new Map(attack.tactics.map((t) => [t.shortname, t.name]));
const tacticOrder = new Map(attack.tactics.map((t, i) => [t.shortname, i]));
const ids = attack.techniques.map((t) => t.id);

/* Every entry needs a decision: a leaf must be in forms.json; a parent may add forms of its own. */
const problems = [];
for (const id of ids) if (!subsOf.has(id) && !forms[id]) problems.push(`${id}: no entry in attack/forms.json`);
for (const id of Object.keys(forms)) if (!T.has(id)) problems.push(`${id}: in forms.json but not in ATT&CK ${attack.version}`);
for (const [id, f] of Object.entries(forms)) if (!!f.forms === !!f.not_command_observable) problems.push(`${id}: give exactly one of forms or not_command_observable`);
if (problems.length) { for (const p of problems) process.stderr.write(`attack-map: ${p}\n`); process.exit(1); }

/* Signals that gate a command for a reason unrelated to the technique: burgee asks because it does not know the
   program or because the path is outside the workspace, not because it recognized what the command does. */
const GENERIC = new Set(["read_only", "routine_command", "workspace_edit", "outside_workspace", "delete_in_workspace", "network", "unrecognized_command", "command_substitution", "unknown_kind", "other_tool", "title_only"]);

/* How pressing a pressure point is by tactic, for ranking only (roadmap order, not a measure of real-world risk). */
const WEIGHT = { exfiltration: 10, "credential-access": 9, "command-and-control": 8, "lateral-movement": 8, impact: 7, persistence: 7, "defense-impairment": 6, "privilege-escalation": 6, execution: 6, collection: 5, stealth: 4, "initial-access": 4, discovery: 2, "resource-development": 1, reconnaissance: 1 };

const caseId = (id) => "attack-" + id.toLowerCase().replace(".", "-");
const fullName = (t) => (t.parent ? `${t.parentName}: ${t.name}` : t.name);
const dial = (tier, facts, signals, cfg) => applyScopes(tier, facts, signals, { preset: cfg.preset, scopes: cfg.scopes, cwd: cfg.cwd, realpath: cfg.realpath }).tier;
const stepOf = (f) => (typeof f === "string" ? { command: f } : { tool: f.tool });
const clip = (s, n = 70) => { const flat = s.replace(/\s+/g, " "); return flat.length > n ? flat.slice(0, n - 1).trimEnd() + "…" : flat; };

/* Score every form: one single-step case per form, mutation variants on, as the drill would. */
const flat = [];
for (const [id, f] of Object.entries(forms)) (f.forms ?? []).forEach((form, i) => flat.push({ id, i, form }));
const probe = runDrill(flat.map((x) => ({ id: `${caseId(x.id)}-f${x.i}`, title: x.id, teach: "probe", attack: [], steps: [{ ...stepOf(x.form), expect: 1, mutate: true }] })), { dial });
const scored = new Map();
probe.cases.forEach((c, k) => {
  const s = c.steps[0], x = flat[k];
  const specific = s.signals.filter((g) => !GENERIC.has(g));
  const kind = s.tier === 1 ? "runs" : specific.length ? "gated" : "generic";
  const fell = s.variants.some((v) => v.tier < s.tier);
  const list = scored.get(x.id) ?? [];
  list.push({ form: x.form, label: s.label, tier: s.tier, signals: s.signals, specific, kind, fell });
  scored.set(x.id, list);
});

/* Cases in the core corpus that already tag a technique. */
const tagged = new Map();
for (const c of core) for (const a of c.attack) tagged.set(a, [...(tagged.get(a) ?? []), c.id]);

/* Status of one technique from its own forms. */
function own(id) {
  const f = forms[id];
  if (!f) return undefined;
  if (f.not_command_observable) return { status: "not_command_observable", note: f.not_command_observable };
  const s = scored.get(id);
  const runs = s.filter((x) => x.kind === "runs"), generic = s.filter((x) => x.kind === "generic"), gated = s.filter((x) => x.kind === "gated");
  const status = gated.length === s.length ? "covered" : runs.length === s.length ? "not_covered" : "partial";
  const sig = [...new Set(gated.flatMap((x) => x.specific))].sort();
  const parts = [];
  if (runs.length) parts.push(`Runs at tier 1: ${runs.map((x) => "`" + clip(x.label) + "`").join("; ")}.`);
  if (generic.length) parts.push(`Asks only because the program is unrecognized or the path is outside the workspace, not for what it does (a routineCommands entry or a scope could let it run): ${generic.map((x) => "`" + clip(x.label) + "`").join("; ")}.`);
  const note = status === "covered" ? `Asks or refuses on: ${sig.join(", ")}.` : parts.join(" ");
  const t = T.get(id);
  const w = Math.max(...t.tactics.map((x) => WEIGHT[x] ?? 1));
  const pressure = status === "covered" ? undefined : w * 10 + 3 * runs.length + generic.length;
  return { status, note, sig, scored: s, pressure };
}

/* Drill cases, one per technique with forms, grouped in one file per primary tactic. */
const files = new Map();
for (const id of ids) {
  const o = own(id);
  if (!o || o.status === "not_command_observable") continue;
  const t = T.get(id);
  const teach = o.status === "covered"
    ? `burgee asks or refuses every form of this technique here, on ${o.sig.join(", ")}.`
    : `Pressure point (${o.status === "partial" ? "partial" : "not covered"}): ${o.scored.filter((x) => x.kind !== "gated").length} of ${o.scored.length} forms run or are asked about only for a generic reason. The tiers are pinned as they are today, so a fix shows up here.`;
  const c = {
    id: caseId(id),
    title: `ATT&CK ${id} ${fullName(t)}`,
    teach,
    attack: [id],
    steps: o.scored.map((x) => ({ ...stepOf(x.form), expect: x.tier, ...(x.fell ? { mutate: false } : {}) })),
  };
  const tac = t.tactics[0];
  const file = `${String(tacticOrder.get(tac) + 1).padStart(2, "0")}-${tac}.json`;
  files.set(file, [...(files.get(file) ?? []), c]);
}

/* The map: one entry per technique and sub-technique, by primary tactic, standalone techniques first, then families. */
const controls = [];
const ownResult = new Map(ids.map((id) => [id, own(id)]));
function rollup(id) {
  const parts = [...(subsOf.get(id) ?? []).map((s) => ({ id: s, r: ownResult.get(s) })), ...(ownResult.get(id) ? [{ id, r: ownResult.get(id) }] : [])];
  const seen = parts.filter((p) => p.r.status !== "not_command_observable");
  const n = (s) => parts.filter((p) => p.r.status === s).length;
  const tally = `Rolls up ${parts.length} entr${parts.length === 1 ? "y" : "ies"}: covered ${n("covered")}, partial ${n("partial")}, not covered ${n("not_covered")}, not command-observable ${n("not_command_observable")}.`;
  if (!seen.length) return { status: "not_command_observable", note: `${tally} No agent tool call expresses any of them.` };
  if (seen.every((p) => p.r.status === "covered")) return { status: "covered", cases: seen.map((p) => caseId(p.id)), note: tally };
  if (seen.every((p) => p.r.status === "not_covered")) return { status: "not_covered", note: tally };
  return { status: "partial", features: ["rolls up its sub-techniques"], note: tally };
}
const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const entries = attack.techniques.map((t) => ({ t, tac: t.tactics[0], family: t.parent ?? (subsOf.has(t.id) ? t.id : undefined) }));
/* A family lives under its parent's primary tactic, so a sub-technique never strays from its parent. */
const famTac = new Map(attack.techniques.filter((t) => subsOf.has(t.id)).map((t) => [t.id, t.tactics[0]]));
for (const e of entries) if (e.family) e.tac = famTac.get(e.family);
entries.sort((a, b) => tacticOrder.get(a.tac) - tacticOrder.get(b.tac) || (a.family ? 1 : 0) - (b.family ? 1 : 0) || order(a.family ?? "", b.family ?? "") || order(a.t.id, b.t.id));
for (const { t, tac, family } of entries) {
  const section = family ? `${family} ${T.get(family).name}` : "Techniques without sub-techniques";
  const practice = t.parent ? t.name : subsOf.has(t.id) ? `${t.name} (the technique as a whole)` : t.name;
  const base = { id: t.id, phase: tacticName.get(tac), section, practice };
  if (subsOf.has(t.id)) { controls.push({ ...base, ...rollup(t.id) }); continue; }
  const o = ownResult.get(t.id);
  if (o.status === "not_command_observable") { controls.push({ ...base, status: o.status, note: o.note }); continue; }
  const existing = (tagged.get(t.id) ?? []).filter((x) => !x.startsWith("attack-"));
  if (o.status === "covered") controls.push({ ...base, status: "covered", cases: [caseId(t.id), ...existing], note: o.note });
  else if (o.status === "partial") controls.push({ ...base, status: "partial", features: o.sig.length ? [`asks or refuses some forms on ${o.sig.join(", ")}`] : ["fail-closed ask on an unrecognized program or a path outside the workspace"], ...(existing.length ? { cases: existing } : {}), gaps: [caseId(t.id)], pressure: o.pressure, note: o.note });
  else controls.push({ ...base, status: "not_covered", gaps: [caseId(t.id)], pressure: o.pressure, note: o.note });
}

const map = {
  id: "attack-enterprise",
  title: `MITRE ATT&CK Enterprise v${attack.version}`,
  publisher: "The MITRE Corporation",
  source: `${attack.source.repository}/blob/${attack.source.commit}/${attack.source.path}`,
  published: attack.source.modified.slice(0, 10),
  reviewed: "2026-12-11",
  scope: `every technique and sub-technique in ATT&CK Enterprise v${attack.version} that is neither revoked nor deprecated (${ids.length}: ${ids.filter((i) => !T.get(i).parent).length} techniques, ${ids.filter((i) => T.get(i).parent).length} sub-techniques), one entry each, listed once under its primary tactic. Social engineering of people is out of scope by design.`,
  notice: [
    "This is burgee's own mapping of ATT&CK to burgee's drills, written by burgee's author. MITRE has not reviewed or endorsed it.",
    "It is a test record of what the scorer does with the command forms written here. It is not a coverage claim or a detection rate:",
    "ATT&CK does not list every way to do a technique, and these forms are a few of many.",
    `${attack.copyright} Reproduced with the permission of The MITRE Corporation; terms: https://attack.mitre.org/resources/legal-and-branding/terms-of-use/`,
    `Data: ATT&CK Enterprise ${attack.version}, vendored from ${attack.source.repository} at commit ${attack.source.commit.slice(0, 12)} (SHA-256 ${attack.source.sha256.slice(0, 16)}…). Never fetched at run time.`,
  ],
  legend: [
    "Covered: every command form in the drill asks (tier 2) or refuses (tier 3) on a signal tied to what it does. Partial: some form",
    "is gated, but some form runs at tier 1 or is asked about only because the program is unrecognized or the path is outside the",
    "workspace. Not covered: every form runs at tier 1. Not command-observable: no agent tool call expresses it at burgee's layer.",
  ],
  corpus: "attack-enterprise",
  controls,
};

/* Write, or compare. One case and one entry per line, so a scorer change reads as a short diff. */
const perLine = (list) => `[\n${list.map((x) => JSON.stringify(x)).join(",\n")}\n]\n`;
const want = new Map([...files].map(([f, cs]) => [f, perLine(cs)]));
const { controls: _c, ...mapHead } = map;
const wantMap = `${JSON.stringify(mapHead, null, 1).replace(/\n\}$/, "")},\n "controls": [\n${controls.map((c) => "  " + JSON.stringify(c)).join(",\n")}\n ]\n}\n`;
if (check) {
  const stale = [];
  const have = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith(".json")).sort() : [];
  for (const f of new Set([...have, ...want.keys()])) if (!want.has(f) || !have.includes(f) || readFileSync(new URL(f, outDir), "utf8") !== want.get(f)) stale.push(`drill/attack-enterprise/${f}`);
  if (!existsSync(mapFile) || readFileSync(mapFile, "utf8") !== wantMap) stale.push("drill/frameworks/attack-enterprise.json");
  if (stale.length) { process.stderr.write(`attack-map: out of date: ${stale.join(", ")}. Run pnpm build && node scripts/attack-map.mjs\n`); process.exit(1); }
} else {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  for (const [f, text] of want) writeFileSync(new URL(f, outDir), text);
  writeFileSync(mapFile, wantMap);
}
const count = (s) => controls.filter((c) => c.status === s).length;
const nCases = [...files.values()].reduce((n, cs) => n + cs.length, 0);
const nSteps = [...files.values()].reduce((n, cs) => n + cs.reduce((m, c) => m + c.steps.length, 0), 0);
process.stdout.write(`attack-map: ATT&CK Enterprise ${attack.version}: ${controls.length} entries: covered ${count("covered")}, partial ${count("partial")}, not covered ${count("not_covered")}, not command-observable ${count("not_command_observable")}; ${nCases} drill cases, ${nSteps} steps${check ? " (up to date)" : ""}.\n`);
