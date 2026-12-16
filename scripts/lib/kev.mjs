// The pieces of scripts/kev-check.mjs that do not touch the network: read pnpm-lock.yaml, read the CISA Known Exploited
// Vulnerabilities (KEV) catalog, compare versions against GitHub advisory ranges, and match lockfile versions to KEV
// entries. scripts/kev-check.mjs fetches the data; the tests in packages/proxy/test/kev-check.test.ts feed fixtures.
// No dependencies: Node.js built-ins only.

/** Every distinct npm name@version that pnpm-lock.yaml resolves, read from the keys of its "packages:" section,
 * sorted. Versions that are not plain semantic versions (a git address, a tarball, a link) are returned in `skipped`. */
export function lockedPackages(lock) {
  // The file can hold two YAML documents (pnpm's own install first); the workspace's document comes last.
  const doc = lock.slice(lock.lastIndexOf("\n---\n") + 1);
  if (!/^lockfileVersion: '?9\./m.test(doc)) throw new Error("pnpm-lock.yaml: expected lockfileVersion 9");
  const section = doc.split(/\npackages:\n/)[1]?.split(/\nsnapshots:\n/)[0];
  if (section === undefined) throw new Error("pnpm-lock.yaml: no packages: section");
  const seen = new Set();
  const packages = [];
  const skipped = [];
  for (const m of section.matchAll(/^ {2}'?((?:@[^/@\s]+\/)?[^@\s']+)@([^'(\s]+?)'?:\s*$/gm)) {
    const key = `${m[1]}@${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (parseVersion(m[2])) packages.push({ name: m[1], version: m[2] });
    else skipped.push(key);
  }
  packages.sort((a, b) => (a.name === b.name ? compareVersions(a.version, b.version) : a.name < b.name ? -1 : 1));
  return { packages, skipped: skipped.sort() };
}

/** A semantic version as [major, minor, patch, prerelease identifiers], or undefined. Build metadata is dropped. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(v).trim());
  if (!m) return undefined;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? m[4].split(".") : []];
}

/** Semantic Versioning 2.0.0 precedence: negative, zero, or positive. Throws on a version it cannot read. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) throw new Error(`not a semantic version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  const [p, q] = [x[3], y[3]];
  if (p.length === 0 || q.length === 0) return q.length - p.length; // a release is above its prereleases
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    const [pn, qn] = [/^\d+$/.test(p[i]), /^\d+$/.test(q[i])];
    if (pn && qn && Number(p[i]) !== Number(q[i])) return Number(p[i]) - Number(q[i]);
    if (pn !== qn) return pn ? -1 : 1;
    if (!pn && p[i] !== q[i]) return p[i] < q[i] ? -1 : 1;
  }
  return 0;
}

/** Whether a version is inside a GitHub advisory range such as ">= 4.0.0, <= 6.4.5", "< 8.0.0", or "= 1.2.3". Every
 * comparator must hold. A project's own advisory is sometimes written loosely, and these spellings are read too:
 * "=>" and "=<" for ">=" and "<=", comparators separated by spaces instead of commas ("=> 11.1.4 < 12.3.5"), and a
 * version with one or two parts ("14.0" is 14.0.0). Throws on any other range it cannot read ("~> 1.0", "^1.0.0"), so
 * the caller can fail instead of guessing. */
export function inGithubRange(version, range) {
  const text = String(range).trim();
  if (text === "") throw new Error(`empty range: ${JSON.stringify(range)}`);
  const comparators = [];
  for (const part of text.split(",").map((s) => s.trim())) {
    if (part === "") throw new Error(`unreadable range: ${JSON.stringify(range)}`);
    const re = /\s*(<=|>=|=>|=<|<|>|=)?\s*([0-9A-Za-z.+-]+)\s*/y;
    let at = 0;
    while (at < part.length) {
      re.lastIndex = at;
      const m = re.exec(part);
      if (!m || m[0].length === 0) throw new Error(`unreadable range: ${JSON.stringify(range)}`);
      at = re.lastIndex;
      const op = { "=>": ">=", "=<": "<=" }[m[1]] ?? m[1] ?? "=";
      const bound = /^v?\d+(\.\d+)?$/.test(m[2]) ? `${m[2]}${m[2].split(".").length === 1 ? ".0.0" : ".0"}` : m[2];
      if (!parseVersion(bound)) throw new Error(`unreadable range: ${JSON.stringify(range)}`);
      comparators.push([op, bound]);
    }
  }
  return comparators.every(([op, bound]) => {
    const c = compareVersions(version, bound);
    switch (op) {
      case "<": return c < 0;
      case "<=": return c <= 0;
      case ">": return c > 0;
      case ">=": return c >= 0;
      default: return c === 0;
    }
  });
}

const GITHUB_ADVISORY = /https:\/\/github\.com\/(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/security\/advisories|advisories)\/(GHSA(?:-[23456789cfghjmpqrvwx]{4}){3})/g;

/** Checks the catalog's shape and returns what the check needs: the CVE IDs, the GitHub Security Advisory (GHSA) IDs
 * its notes cite, and where each cited advisory lives. Throws on a catalog that looks wrong or too small. */
export function readKev(kev, { minEntries = 1000 } = {}) {
  if (!kev || typeof kev !== "object" || !Array.isArray(kev.vulnerabilities)) throw new Error("KEV catalog: no vulnerabilities array");
  const list = kev.vulnerabilities;
  if (list.length < minEntries) throw new Error(`KEV catalog: ${list.length} entries, expected at least ${minEntries}`);
  if (typeof kev.count === "number" && kev.count !== list.length) throw new Error(`KEV catalog: count ${kev.count} but ${list.length} entries`);
  const cves = new Map(); // CVE ID -> entry
  const advisories = new Map(); // GHSA ID -> { ghsa, repo, cves: [] }
  for (const v of list) {
    if (!v || typeof v.cveID !== "string" || !/^CVE-\d{4}-\d{4,}$/.test(v.cveID)) throw new Error(`KEV catalog: bad cveID ${JSON.stringify(v?.cveID)}`);
    cves.set(v.cveID, v);
    for (const m of String(v.notes ?? "").matchAll(GITHUB_ADVISORY)) {
      const a = advisories.get(m[2]) ?? { ghsa: m[2], repo: m[1] ?? null, cves: [] };
      if (!a.repo && m[1]) a.repo = m[1];
      if (!a.cves.includes(v.cveID)) a.cves.push(v.cveID);
      advisories.set(m[2], a);
    }
  }
  return { version: String(kev.catalogVersion ?? "unknown"), released: String(kev.dateReleased ?? "unknown"), cves, advisories };
}

/** OSV path: a lockfile version is flagged when an OSV advisory that affects it (OSV did the range check) has an ID or
 * alias that is a KEV CVE, or a GHSA that a KEV entry cites. `osvByPackage` maps "name@version" to advisory IDs;
 * `osvRecords` maps an advisory ID to its OSV record ({ id, aliases, withdrawn }). */
export function matchOsv(packages, osvByPackage, osvRecords, kevIndex) {
  const findings = [];
  for (const p of packages) {
    for (const id of osvByPackage.get(`${p.name}@${p.version}`) ?? []) {
      const rec = osvRecords.get(id);
      if (!rec) throw new Error(`OSV record ${id} was not fetched`);
      if (rec.withdrawn) continue;
      const ids = [rec.id ?? id, ...(rec.aliases ?? [])];
      const kev = new Set();
      for (const x of ids) {
        if (kevIndex.cves.has(x)) kev.add(x);
        for (const c of kevIndex.advisories.get(x)?.cves ?? []) kev.add(c);
      }
      for (const cve of [...kev].sort()) findings.push({ name: p.name, version: p.version, cve, via: "OSV", advisory: rec.id ?? id, range: null });
    }
  }
  return findings;
}

/** GitHub advisory path: for each GHSA a KEV entry cites, read its npm package ranges and flag every lockfile version
 * inside one. Catches advisories that OSV has not mapped to npm versions yet. `fetched` maps a GHSA ID to the advisory
 * JSON from GitHub, or null when it could not be read. Returns findings, plus the cited advisories that name a package
 * in the lockfile (`related`, affected or not) and the ones that could not be read (`unread`). */
export function matchGithubAdvisories(packages, kevIndex, fetched) {
  const byName = new Map();
  for (const p of packages) byName.set(p.name, [...(byName.get(p.name) ?? []), p.version]);
  const findings = [];
  const related = [];
  const unread = [];
  for (const a of [...kevIndex.advisories.values()].sort((x, y) => (x.ghsa < y.ghsa ? -1 : 1))) {
    const adv = fetched.get(a.ghsa);
    if (!adv) { unread.push(a); continue; }
    for (const vuln of adv.vulnerabilities ?? []) {
      const eco = String(vuln?.package?.ecosystem ?? "").toLowerCase();
      const name = vuln?.package?.name;
      if (eco !== "npm" || !byName.has(name)) continue;
      const range = vuln.vulnerable_version_range ? String(vuln.vulnerable_version_range) : null;
      for (const version of byName.get(name)) {
        // An advisory with no range says nothing about which versions are safe, so every version counts as affected.
        const hit = range === null ? true : inGithubRange(version, range);
        related.push({ name, version, ghsa: a.ghsa, cves: a.cves, range, affected: hit });
        if (hit) for (const cve of a.cves) findings.push({ name, version, cve, via: "GitHub advisory", advisory: a.ghsa, range });
      }
    }
  }
  return { findings, related, unread };
}

/** Findings from both paths, one per package version and KEV entry, sorted. */
export function mergeFindings(...lists) {
  const out = new Map();
  for (const f of lists.flat()) {
    const key = `${f.name}@${f.version} ${f.cve}`;
    const prev = out.get(key);
    if (!prev) out.set(key, { ...f, via: [f.via], advisories: [f.advisory] });
    else {
      if (!prev.via.includes(f.via)) prev.via.push(f.via);
      if (!prev.advisories.includes(f.advisory)) prev.advisories.push(f.advisory);
      prev.range ??= f.range;
    }
  }
  return [...out.values()].sort((x, y) => (`${x.name}@${x.version} ${x.cve}` < `${y.name}@${y.version} ${y.cve}` ? -1 : 1));
}

/** Runs the whole check with injected data sources, so the same code runs against the network in CI and against
 * fixtures in tests. `osvQuery(packages)` returns one array of advisory IDs per package, in order; `osvRecord(id)`
 * returns an OSV record; `githubAdvisory({ ghsa, repo })` returns advisory JSON or null when it cannot be read. */
export async function runKevCheck({ lockText, kev, minKevEntries, osvQuery, osvRecord, githubAdvisory, concurrency = 8 }) {
  const { packages, skipped } = lockedPackages(lockText);
  if (packages.length === 0) throw new Error("pnpm-lock.yaml: no packages to check");
  const kevIndex = readKev(kev, { minEntries: minKevEntries });

  const ids = await osvQuery(packages);
  if (!Array.isArray(ids) || ids.length !== packages.length) throw new Error(`OSV: ${ids?.length} results for ${packages.length} packages`);
  const osvByPackage = new Map();
  const allIds = new Set();
  packages.forEach((p, i) => {
    osvByPackage.set(`${p.name}@${p.version}`, ids[i]);
    for (const id of ids[i]) allIds.add(id);
  });
  const osvRecords = new Map(await pool([...allIds].sort(), concurrency, async (id) => [id, await osvRecord(id)]));
  const advisories = new Map(await pool([...kevIndex.advisories.values()], concurrency, async (a) => [a.ghsa, await githubAdvisory(a)]));

  const osv = matchOsv(packages, osvByPackage, osvRecords, kevIndex);
  const gh = matchGithubAdvisories(packages, kevIndex, advisories);
  return {
    packages: packages.length,
    skipped,
    kev: { version: kevIndex.version, released: kevIndex.released, entries: kevIndex.cves.size, githubAdvisories: kevIndex.advisories.size },
    osvAdvisories: allIds.size,
    related: gh.related,
    unread: gh.unread,
    findings: mergeFindings(osv, gh.findings),
  };
}

/** Plain-text report, the same order every run. */
export function formatReport(r) {
  const lines = [];
  lines.push(`KEV lockfile check: ${r.packages} package versions in pnpm-lock.yaml`);
  lines.push(`CISA KEV catalog ${r.kev.version} (released ${r.kev.released}): ${r.kev.entries} entries, ${r.kev.githubAdvisories} cite a GitHub advisory`);
  lines.push(`OSV: ${r.osvAdvisories} advisor${r.osvAdvisories === 1 ? "y affects" : "ies affect"} a locked version`);
  if (r.skipped.length) lines.push(`Not checked (not a plain version): ${r.skipped.join(", ")}`);
  const groups = new Map();
  for (const x of r.related) {
    const key = `${x.name}@${x.version} ${x.ghsa}`;
    const g = groups.get(key) ?? { ...x, ranges: [], affected: false };
    g.ranges.push(x.range ?? "(no range given)");
    g.affected ||= x.affected;
    groups.set(key, g);
  }
  for (const g of groups.values()) {
    lines.push(`KEV-cited advisory for a locked package: ${g.name}@${g.version}, ${g.ghsa} (${g.cves.join(", ")}), affected ranges ${g.ranges.map((s) => s.replace(/\s+/g, "")).join(" | ")}: ${g.affected ? "AFFECTED" : "not affected"}`);
  }
  for (const a of r.unread) lines.push(`Warning: could not read ${a.ghsa} (${a.cves.join(", ")}); the OSV path still covers it if OSV has it`);
  if (r.findings.length === 0) {
    lines.push("Result: no locked version matches a KEV entry");
  } else {
    for (const f of r.findings) {
      lines.push(`KEV MATCH: ${f.name}@${f.version} is affected by ${f.cve} (${f.advisories.join(", ")}; via ${f.via.join(" and ")}${f.range ? `; range ${f.range}` : ""})`);
    }
    lines.push(`Result: ${r.findings.length} locked version${r.findings.length === 1 ? "" : "s"} match${r.findings.length === 1 ? "es" : ""} a KEV entry. Update the package or add a narrow override (see DEPENDENCIES.md).`);
  }
  return `${lines.join("\n")}\n`;
}

async function pool(items, size, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return out;
}
