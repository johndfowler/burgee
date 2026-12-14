#!/usr/bin/env node
// CHANGELOG fragments. Each pull request adds one file under changes/unreleased/ instead of editing CHANGELOG.md,
// so pull requests in flight at the same time do not collide on one file. At release time this script assembles them
// into a "## X.Y.Z (YYYY-MM-DD)" section at the top of CHANGELOG.md and removes them.
//
//   node scripts/changelog.mjs --check                 validate every fragment (CI runs this through the tests)
//   node scripts/changelog.mjs --preview               print the section the fragments would make, change nothing
//   node scripts/changelog.mjs --assemble 1.0.0 [--date 2026-12-15] [--intro FILE]
//
// A fragment is Markdown with a small header:
//
//   ---
//   section: Tightened
//   ---
//   - **Bold lead.** Plain-English text.
//
// Node.js built-ins only; no network.
import { readdirSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";

// Order is the order sections appear in the assembled release. "Read before you upgrade" always comes first.
export const SECTIONS = [
  "Read before you upgrade",
  "Added",
  "Tightened",
  "Changed",
  "Fixed",
  "Scorer server",
  "Continuous integration",
  "Tests",
  "Docs",
];

const NAME = /^[a-z0-9][a-z0-9-]{0,62}\.md$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Parse one fragment's text. Returns { section, body } or throws with a reason. */
export function parseFragment(text, name = "fragment") {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) throw new Error(`${name}: must start with a "---" header block`);
  const header = {};
  for (const line of m[1].split("\n")) {
    if (!line.trim()) continue;
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) throw new Error(`${name}: header line not "key: value": ${JSON.stringify(line)}`);
    header[kv[1]] = kv[2].trim();
  }
  for (const key of Object.keys(header)) {
    if (key !== "section") throw new Error(`${name}: unknown header key "${key}" (only "section")`);
  }
  if (!header.section) throw new Error(`${name}: header needs "section"`);
  if (!SECTIONS.includes(header.section)) {
    throw new Error(`${name}: section "${header.section}" is not one of: ${SECTIONS.join(", ")}`);
  }
  const body = m[2].trim();
  if (!body) throw new Error(`${name}: empty body`);
  if (!body.startsWith("- ")) throw new Error(`${name}: body must be one or more "- " list items`);
  if (/^#{1,6}\s/m.test(body)) throw new Error(`${name}: no headings in a fragment; the section comes from the header`);
  if (/<!--/.test(body)) throw new Error(`${name}: no HTML comments`);
  // eslint-disable-next-line no-control-regex
  if (/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/.test(body)) {
    throw new Error(`${name}: invisible or direction-changing Unicode`);
  }
  return { section: header.section, body };
}

/** Read every fragment in dir. Returns [{ name, section, body }] sorted by name. */
export function readFragments(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name === ".gitkeep") continue;
    if (!NAME.test(name)) throw new Error(`${name}: fragment names are lowercase words joined by hyphens, ending .md`);
    out.push({ name, ...parseFragment(readFileSync(join(dir, name), "utf8"), name) });
  }
  return out;
}

/** Build the release section text from fragments. */
export function buildSection(fragments, version, date, intro = "") {
  if (!VERSION.test(version)) throw new Error(`version "${version}" is not X.Y.Z`);
  if (!DATE.test(date)) throw new Error(`date "${date}" is not YYYY-MM-DD`);
  const lines = [`## ${version} (${date})`, ""];
  if (intro.trim()) lines.push(intro.trim(), "");
  for (const section of SECTIONS) {
    const items = fragments.filter((f) => f.section === section);
    if (items.length === 0) continue;
    lines.push(`### ${section}`, "");
    for (const f of items) lines.push(f.body);
    lines.push("");
  }
  return lines.join("\n");
}

/** Insert a section above the first "## " heading of a changelog. */
export function insertSection(changelog, section) {
  const at = changelog.search(/^## /m);
  if (at < 0) return `${changelog.trimEnd()}\n\n${section}`;
  return `${changelog.slice(0, at)}${section}\n${changelog.slice(at)}`;
}

function main(argv) {
  const root = resolve(import.meta.dirname, "..");
  const dir = join(root, "changes", "unreleased");
  const arg = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const fragments = readFragments(dir);
  if (argv.includes("--check")) {
    process.stdout.write(`${fragments.length} fragment(s) OK\n`);
    return 0;
  }
  const version = arg("--assemble") ?? (argv.includes("--preview") ? "0.0.0" : undefined);
  if (!version) {
    process.stderr.write("usage: changelog.mjs --check | --preview | --assemble X.Y.Z [--date YYYY-MM-DD] [--intro FILE]\n");
    return 2;
  }
  const date = arg("--date") ?? new Date().toISOString().slice(0, 10);
  const introFile = arg("--intro");
  const intro = introFile ? readFileSync(introFile, "utf8") : "";
  const section = buildSection(fragments, version, date, intro);
  if (argv.includes("--preview")) {
    process.stdout.write(section);
    return 0;
  }
  if (fragments.length === 0) {
    process.stderr.write("no fragments in changes/unreleased/\n");
    return 1;
  }
  const file = join(root, "CHANGELOG.md");
  const text = readFileSync(file, "utf8");
  if (text.includes(`\n## ${version} (`)) {
    process.stderr.write(`CHANGELOG.md already has a ${version} section\n`);
    return 1;
  }
  writeFileSync(file, insertSection(text, section));
  for (const f of fragments) rmSync(join(dir, f.name));
  process.stdout.write(`assembled ${fragments.length} fragment(s) into ${version}\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  }
}
