#!/usr/bin/env node
// Writes the Homebrew formula for one burgee release from burgee.rb.template, with the SHA-256 of the two release
// tarballs it installs. The release workflow runs it on the packed tarballs and attaches the result (burgee.rb) to the
// GitHub Release; docs/RELEASING.md says how it reaches the tap (johndfowler/homebrew-tap, Formula/burgee.rb).
//
//   node packaging/homebrew/gen-formula.mjs --version X.Y.Z --dir <folder with the two .tgz files> [--out burgee.rb]
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const here = import.meta.dirname;

/** The formula text for a version, given the two tarballs' SHA-256 (hex). */
export function renderFormula({ version, gateSha256, coreSha256, template = readFileSync(join(here, "burgee.rb.template"), "utf8") }) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`gen-formula: not a version: ${version}`);
  for (const [name, sha] of [["gate", gateSha256], ["core", coreSha256]]) {
    if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error(`gen-formula: ${name} SHA-256 is not 64 hex characters`);
  }
  const out = template.replaceAll("{{VERSION}}", version).replaceAll("{{GATE_SHA256}}", gateSha256).replaceAll("{{CORE_SHA256}}", coreSha256);
  if (/\{\{[A-Z0-9_]+\}\}/.test(out)) throw new Error("gen-formula: the template has a placeholder this script does not fill");
  return out;
}

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

if (process.argv[1] && resolve(process.argv[1]) === resolve(here, "gen-formula.mjs")) {
  const { values } = parseArgs({ options: { version: { type: "string" }, dir: { type: "string" }, out: { type: "string" } } });
  if (!values.version || !values.dir) {
    console.error("usage: gen-formula.mjs --version X.Y.Z --dir <folder with the release tarballs> [--out burgee.rb]");
    process.exit(2);
  }
  const v = values.version;
  const text = renderFormula({
    version: v,
    gateSha256: sha256(join(values.dir, `johndfowler-burgee-${v}.tgz`)),
    coreSha256: sha256(join(values.dir, `johndfowler-burgee-core-${v}.tgz`)),
  });
  if (values.out) writeFileSync(values.out, text);
  else process.stdout.write(text);
}
