// Checks the SBOMs the release build writes, before anything is signed or attached. Run by the release build and by
// the release-files dry run in CI, right after the "Pack, SBOMs, and checksums" step:
//
//   node scripts/check-sboms.mjs <dir>      default: release
//
// For each tarball <name>-<version>.tgz in <dir> there must be a CycloneDX SBOM <name>-<version>.cdx.json and an SPDX
// SBOM <name>-<version>.spdx.json, both from `pnpm sbom`. Each one must be JSON in its format, describe that package at
// that version, and the two must list the same dependencies (by package URL). Every SBOM must be in SHA256SUMS.
// Exit 0 all good, 1 a problem (each one printed). Node.js built-ins only, no network.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const dir = resolve(process.argv[2] ?? "release");
const problems = [];
const bad = (msg) => problems.push(msg);
const read = (f) => {
  try {
    return JSON.parse(readFileSync(join(dir, f), "utf8"));
  } catch (e) {
    bad(`${f}: not readable JSON (${e.message})`);
    return null;
  }
};

const tarballs = readdirSync(dir).filter((f) => f.endsWith(".tgz")).sort();
if (!tarballs.length) bad(`no .tgz files in ${dir}`);
const sums = existsSync(join(dir, "SHA256SUMS"))
  ? new Set(readFileSync(join(dir, "SHA256SUMS"), "utf8").split("\n").map((l) => l.trim().split(/\s+\*?/)[1]).filter(Boolean))
  : null;
if (!sums) bad("SHA256SUMS is missing");

for (const tgz of tarballs) {
  const base = tgz.slice(0, -".tgz".length);
  const m = /^(.+)-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(base);
  if (!m) {
    bad(`${tgz}: name does not end in -X.Y.Z`);
    continue;
  }
  const version = m[2];
  const cdxFile = `${base}.cdx.json`;
  const spdxFile = `${base}.spdx.json`;
  for (const f of [cdxFile, spdxFile]) {
    if (!existsSync(join(dir, f))) bad(`${f}: missing for ${tgz}`);
    else if (sums && !sums.has(f)) bad(`${f}: not listed in SHA256SUMS`);
  }
  if (!existsSync(join(dir, cdxFile)) || !existsSync(join(dir, spdxFile))) continue;

  const cdx = read(cdxFile);
  const spdx = read(spdxFile);
  if (!cdx || !spdx) continue;

  // CycloneDX: format, spec version, and the package it describes.
  if (cdx.bomFormat !== "CycloneDX") bad(`${cdxFile}: bomFormat is ${JSON.stringify(cdx.bomFormat)}, not "CycloneDX"`);
  if (!/^1\.\d+$/.test(String(cdx.specVersion))) bad(`${cdxFile}: specVersion ${JSON.stringify(cdx.specVersion)} is not 1.x`);
  const top = cdx.metadata?.component;
  if (top?.version !== version) bad(`${cdxFile}: describes version ${JSON.stringify(top?.version)}, not ${version}`);
  if (!Array.isArray(cdx.components ?? [])) bad(`${cdxFile}: components is not a list`);

  // SPDX: format, the document describes one root package, at this version, named like the CycloneDX one.
  if (!/^SPDX-2\.\d+$/.test(String(spdx.spdxVersion))) bad(`${spdxFile}: spdxVersion ${JSON.stringify(spdx.spdxVersion)} is not SPDX-2.x`);
  if (spdx.dataLicense !== "CC0-1.0") bad(`${spdxFile}: dataLicense is ${JSON.stringify(spdx.dataLicense)}, not "CC0-1.0"`);
  const packages = Array.isArray(spdx.packages) ? spdx.packages : [];
  const described = (spdx.relationships ?? []).filter((r) => r.spdxElementId === "SPDXRef-DOCUMENT" && r.relationshipType === "DESCRIBES").map((r) => r.relatedSpdxElement);
  const root = packages.filter((p) => described.includes(p.SPDXID));
  if (root.length !== 1) bad(`${spdxFile}: describes ${root.length} packages, not 1`);
  else {
    if (root[0].versionInfo !== version) bad(`${spdxFile}: describes version ${JSON.stringify(root[0].versionInfo)}, not ${version}`);
    const cdxName = top?.group ? `${top.group}/${top.name}` : top?.name;
    if (cdxName && root[0].name !== cdxName) bad(`${spdxFile}: describes ${root[0].name}, the CycloneDX SBOM ${cdxName}`);
  }

  // Both list the same dependencies, by package URL.
  const purl = (p) => (p.externalRefs ?? []).find((r) => r.referenceType === "purl")?.referenceLocator;
  const fromCdx = new Set((cdx.components ?? []).map((c) => c.purl).filter(Boolean));
  const fromSpdx = new Set(packages.filter((p) => !described.includes(p.SPDXID)).map(purl).filter(Boolean));
  const onlyCdx = [...fromCdx].filter((p) => !fromSpdx.has(p));
  const onlySpdx = [...fromSpdx].filter((p) => !fromCdx.has(p));
  if (onlyCdx.length || onlySpdx.length) bad(`${base}: the SBOMs disagree (only CycloneDX: ${onlyCdx.join(", ") || "none"}; only SPDX: ${onlySpdx.join(", ") || "none"})`);
  else console.log(`${base}: CycloneDX ${cdx.specVersion} and ${spdx.spdxVersion}, ${fromCdx.size} dependencies, the same in both`);
}

if (problems.length) {
  for (const p of problems) console.error(`::error::${p}`);
  process.exit(1);
}
