// Writes DEPENDENCIES.md: every runtime and development dependency of every package in this repo, with the
// installed version, its license, and one plain line on why it is here.
//   node scripts/gen-deps.mjs           rewrite DEPENDENCIES.md
//   node scripts/gen-deps.mjs --check   exit 1 if DEPENDENCIES.md is stale (run in CI and in the test suite)
// Versions and licenses are read from each package's installed copy (pnpm install --frozen-lockfile, so they follow
// pnpm-lock.yaml). The Python example has no lockfile: its pins come from requirements.txt. The "why" lines are kept
// below; a dependency with no line fails the run, so a new dependency cannot land without one. GitHub Actions used by
// .github/workflows are listed too, with the commit each one is pinned to; a new action needs a WHY_ACTION line and a
// license in ACTION_LICENSE. The Python example's CI install file (requirements.lock, with hashes) must pin every
// package in requirements.txt to the same version.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "DEPENDENCIES.md");

const WHY = {
  "@agentclientprotocol/sdk": "Agent Client Protocol (ACP) message types and stream framing for the gate.",
  "@ai-sdk/mcp": "Model Context Protocol (MCP) client for optional remote scoring; no model is called.",
  "@ai-sdk/react": "React hooks for the trace viewer's chat-style explanation panel.",
  "@johndfowler/burgee": "The burgee gate itself (workspace package).",
  "@johndfowler/burgee-core": "The shared scoring core (workspace package).",
  "@opentelemetry/api": "OpenTelemetry tracing interface: one span per decision. In the scorer, eve (1.11.0 and later) shares this copy for its own tracing, so the scorer's spans record (packages/scorer/test/tracing.test.ts checks).",
  "@opentelemetry/core": "OpenTelemetry helpers used by the trace file exporter.",
  "@opentelemetry/sdk-trace-base": "OpenTelemetry tracer and exporters for decision spans; in the scorer, development only: an in-memory exporter in its tests checks that the burgee score span carries the tier and score and nothing else.",
  "@sveltejs/adapter-vercel": "Deploys the SvelteKit example.",
  "@sveltejs/kit": "SvelteKit framework for the SvelteKit example.",
  "@sveltejs/vite-plugin-svelte": "Builds Svelte components in the SvelteKit example.",
  "@types/node": "Type definitions for Node.js, for type checking.",
  "@types/react": "Type definitions for React, for type checking.",
  "@types/react-dom": "Type definitions for React DOM, for type checking.",
  "@ui-sdk/core": "Base styles for the viewer's interface components, and what @ui-sdk/react builds on.",
  "@ui-sdk/react": "React bindings for the trace viewer's interface components.",
  "@vercel/analytics": "Page view analytics for the viewer (URLs redacted).",
  "@vercel/config": "Typed project settings for Vercel deployments.",
  "@vercel/functions": "Serverless function helpers and custom metrics in the viewer.",
  "@vercel/otel": "OpenTelemetry setup for the viewer on Vercel.",
  "@vercel/sandbox": "Isolated sandbox for the viewer's live demo runs (off unless switched on).",
  "@vercel/sdk": "Scripted project setup (scripts/vercel-setup.ts, dry run by default).",
  "@vercel/speed-insights": "Page speed measurements for the viewer (URLs redacted).",
  "ai": "AI SDK: MCP tool calls and tool fingerprint pinning for remote scoring; never chooses a tier.",
  "smol-toml": "TOML parser and writer for burgee hook codex --install --preset team, which reads and tightens Codex's admin requirements.toml. TOML 1.1, tested against the official toml-test suite, BSD-3-Clause, no dependencies of its own. Pinned exact. Loaded only by the installer, never by the hook or the gate; burgee never hand-rolls a TOML parser.",
  "jose": "JSON Web Token and JWK Set primitives. The gate verifies an optional signed intent token (intent+jwt, draft-chen-oauth-agent-intent-token-05) with it, offline against a local JWK Set: signature, typ, issuer, audience, exp/nbf/iat, and an explicit asymmetric algorithm allowlist (none and HS256 are refused), plus the RFC 7638 thumbprint for cnf binding. In optional Workload Authorization Grant (WAG) mode the viewer verifies access tokens with it, and the gate only decodes the grant it forwards. Maintained, no dependencies; burgee never hand-rolls JWT parsing or crypto.",
  "@noble/post-quantum": "ML-DSA-65 (NIST FIPS 204) for the decision ledger's hybrid signature on Node.js 22, whose node:crypto has no ML-DSA; Node.js 24 and 26 use node:crypto instead. Pinned exact (0.7.1, released 2026-08-27, not the newest 0.8.0 of 2026-12-08, to let a release settle). Pure JavaScript, no install scripts; its own dependencies are the same author's @noble/hashes, @noble/curves, and @noble/ciphers. Not independently audited (self-audited at 0.6.1) and no constant-time claim, per its README; see docs/post-quantum.md. burgee never hand-rolls crypto.",
  "botid": "Bot protection on the viewer's routes that cost money.",
  "emulate": "Fake GitHub and Stripe APIs on this computer for pnpm fakes (development only, pinned).",
  "esbuild": "Bundles the offline scorer for the static drop site.",
  "fast-check": "Property-based tests for the scoring core (packages/core/test/fuzz): random inputs with a fixed seed, so CI runs are repeatable. Development only, pinned exact; never in a runtime build.",
  "eve": "MCP server runtime for the scorer package.",
  "h3": "HTTP framework for the Nitro example.",
  "jiti": "Loads the TypeScript configuration for the Nitro example.",
  "next": "Next.js framework for the trace viewer.",
  "nitro": "Nitro build tooling for the Nitro example.",
  "react": "React, for the trace viewer.",
  "react-dom": "React DOM rendering for the trace viewer.",
  "rolldown": "Bundles the Nitro server for Vercel.",
  "streamdown": "Renders streamed Markdown in the viewer.",
  "svelte": "Svelte, for the SvelteKit example.",
  "turbo": "Turborepo: runs build, typecheck, and test across the workspace.",
  "typescript": "TypeScript compiler, for builds and type checking.",
  "vite": "Build tool for the SvelteKit example.",
  "vitest": "Test runner.",
  "workflow": "Workflow SDK: durable tier 2 approval waits in the viewer (token-protected).",
  "zod": "Validates burgee.json and protocol messages; unknown keys are an error.",
  // Python (examples/fastapi)
  "fastapi": "FastAPI web framework for the Python example.",
  "pydantic": "Validates request bodies in the Python example.",
  "httpx": "HTTP client used by the Python example's tests.",
  "pytest": "Test runner for the Python example.",
};
/* GitHub Actions, keyed by the action as written before the @ (owner/repo or owner/repo/path). */
const WHY_ACTION = {
  "actions/attest-build-provenance": "Release workflow only: keyless SLSA build provenance for the release tarballs, SBOMs, and Homebrew formula, and for the container image pushed to GHCR (GitHub OIDC and Sigstore; no stored key).",
  "actions/download-artifact": "Release workflow only: the jobs that sign, push, or publish (publish, container, npm) take the built files and image from the read-only build job instead of checking out and installing.",
  "actions/checkout": "Checks out the repository (credentials not kept).",
  "actions/setup-node": "Installs Node.js for the CI matrix, the image check, the KEV lockfile check (in CI and daily), the registry signature and provenance check (Node.js 24, for npm 11), the release build and its pull request dry run, and (for its bundled npm CLI only) the npm publish job.",
  "actions/setup-python": "Installs Python for the FastAPI example's tests and for zizmor.",
  "actions/upload-artifact": "Keeps the Scorecard SARIF file for five days, and hands the release build's files and image to the jobs that publish them (kept one day).",
  "github/codeql-action/analyze": "CodeQL static analysis: runs the queries and uploads results to code scanning.",
  "github/codeql-action/init": "CodeQL static analysis: sets up the languages and query suite.",
  "github/codeql-action/upload-sarif": "Uploads Scorecard findings to code scanning.",
  "google/osv-scanner-action/osv-scanner-action": "OSV advisory scan (osv.yml): checks pnpm-lock.yaml and the two pip lock files against the OSV database; any advisory fails the run.",
  "ossf/scorecard-action": "OpenSSF Scorecard: checks supply-chain practices and publishes the README badge result.",
  "pnpm/action-setup": "Installs pnpm (version from package.json packageManager).",
};
/* Licenses of the action repositories, as stated in each repository's LICENSE file. */
const ACTION_LICENSE = {
  "actions/attest-build-provenance": "MIT",
  "actions/checkout": "MIT",
  "actions/download-artifact": "MIT",
  "actions/setup-node": "MIT",
  "actions/setup-python": "MIT",
  "actions/upload-artifact": "MIT",
  "github/codeql-action": "MIT",
  "google/osv-scanner-action": "Apache-2.0",
  "ossf/scorecard-action": "Apache-2.0",
  "pnpm/action-setup": "MIT",
};
/* Security overrides in pnpm-workspace.yaml, keyed by the selector as written (parent>child). Each one forces a fixed
   version past a parent that pins a vulnerable one; a new override needs a line here, so it cannot land without a reason. */
const WHY_OVERRIDE = {
  "@mapbox/node-pre-gyp>tar": "Fixes the tar advisories that need 8.2.1 or later (GHSA-4fq2-59rh-c7cw, GHSA-q375-c72j-q2hj, GHSA-7c32-79xj-j3jp, and others). node-pre-gyp 2.0.3, its newest release, still declares tar ^7.4.0. Reached only through @vercel/nft in the Nitro and SvelteKit example builds, which load node-pre-gyp's find helper and never its tar commands.",
  "@vercel/routing-utils>path-to-regexp": "Fixes GHSA-9wv6-86v2-598j (needs 6.3.0). routing-utils 6.6.2, its newest release, still pins 6.1.0 exactly. Viewer only (via @vercel/config); not in a published package.",
  "@vercel/cli-auth>zod": "Fixes GHSA-mrhx-c7xc-m3w5 (needs 4.6.6). cli-auth 0.0.1 pins zod 4.1.11 exactly and @workflow/cli 5.4.4, its newest release, still pins cli-auth 0.0.1. Viewer only.",
  "@vercel/cli-config>zod": "Fixes GHSA-mrhx-c7xc-m3w5 (needs 4.6.6). cli-config 0.3.1 pins zod 4.1.11 exactly, reached through the same @workflow/cli chain. Viewer only.",
  "@oclif/core>minimatch": "Fixes GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249 (need 11.0.8), and GHSA-p9q2-3w37-w9wr (needs 11.0.25). @oclif/core 4.11.4 pins minimatch 10.2.6 exactly and @workflow/cli 5.4.4 still pins that @oclif/core. It calls only minimatch(path, pattern), which 11 keeps. Viewer only.",
  "@vercel/queue>minimatch": "Same minimatch advisories. @vercel/queue 0.11.1 and 0.12.0 both pin minimatch 10.x. It calls only minimatch(path, pattern), which 11 keeps. Viewer only.",
  "readdir-glob>minimatch": "Same minimatch advisories. readdir-glob 3.0.0 (via archiver 8.0.0, its newest release) pins minimatch 10.x. It uses new Minimatch(...).match(), which 11 keeps. Example builds only.",
};
/* Tools CI installs with pip from a hash-pinned requirements file under .github/ (one folder per tool). */
const WHY_CI_TOOL = {
  zizmor: "Static analysis of the workflows and Dependabot settings (zizmor.yml); offline, any finding fails the check.",
};
const CI_TOOL_LICENSE = { zizmor: "MIT" };
/* Base images in the Dockerfile, keyed by the image name before the tag. Each FROM must be pinned by digest. */
const WHY_IMAGE = {
  node: "Dockerfile check stage only: runs the deployed burgee once (--version, --help) on the same Node.js major as the final image, and sets file modes. Not in the image people run.",
  "gcr.io/distroless/nodejs24-debian13": "Base of the container image (ghcr.io/johndfowler/burgee): Node.js 24 on Debian 13 with no shell or package manager, run as the unprivileged user 65532.",
};
const IMAGE_LICENSE = { node: "MIT (Node.js image; Debian packages under their own licenses)", "gcr.io/distroless/nodejs24-debian13": "Apache-2.0 (distroless; Debian packages and Node.js under their own licenses)" };
/* The Python example has no lockfile or installed copy to read a license from, so its licenses are recorded here. */
const PY_LICENSE = { fastapi: "MIT", pydantic: "MIT", httpx: "BSD-3-Clause", pytest: "MIT" };

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const dirs = [".", ...["packages", "examples"].flatMap((d) => readdirSync(join(ROOT, d)).sort().map((x) => `${d}/${x}`))]
  .filter((d) => existsSync(join(ROOT, d, "package.json")));

const missing = [];
const why = (n) => { if (!WHY[n]) missing.push(n); return WHY[n] ?? "(missing: add a line in scripts/gen-deps.mjs)"; };
const cell = (s) => String(s).replace(/[\\|]/g, "\\$&");

function installed(dir, name, range) {
  const f = join(ROOT, dir, "node_modules", name, "package.json");
  if (!existsSync(f)) throw new Error(`gen-deps: ${name} is not installed in ${dir}. Run pnpm install --frozen-lockfile first.`);
  const p = readJson(f);
  const license = typeof p.license === "string" ? p.license : Array.isArray(p.licenses) ? p.licenses.map((l) => l.type ?? l).join(" OR ") : "UNKNOWN";
  return { version: range.startsWith("workspace:") ? `${p.version} (workspace)` : p.version, license };
}

const lines = [
  "# Dependencies",
  "",
  "Every runtime and development dependency of every package in this repository: the installed version, its license, and why it is here.",
  "",
  "This file is generated by [`scripts/gen-deps.mjs`](scripts/gen-deps.mjs) from each `package.json`, the installed packages (which follow `pnpm-lock.yaml`), the workflows in `.github/workflows`, and the `Dockerfile`. Do not edit it by hand: run `node scripts/gen-deps.mjs`. Continuous integration and the test suite run `node scripts/gen-deps.mjs --check`, which fails when this file is stale.",
  "",
  "`@johndfowler/burgee-core` has no runtime dependencies. Scoring never needs the network or a model.",
  "",
  "Tools burgee knows how to score but does not depend on or install: [agent-browser](https://github.com/vercel-labs/agent-browser) and [portless](https://github.com/vercel-labs/portless) (rules added 2026-12-09, see `docs/adr/0010-browser-agents-and-local-trust-store.md`). Their command names are matched as text; neither package is in any `package.json`.",
  "",
  "Vendored data, not a package: [`packages/core/drill/attack/enterprise-attack.json`](packages/core/drill/attack/enterprise-attack.json), the technique and sub-technique names and IDs of MITRE ATT&CK Enterprise, one pinned release taken from MITRE's [attack-stix-data](https://github.com/mitre-attack/attack-stix-data) repository (version, commit, and SHA-256 are in the file). © The MITRE Corporation, reproduced and distributed with the permission of The MITRE Corporation under the [ATT&CK terms of use](https://attack.mitre.org/resources/legal-and-branding/terms-of-use/). Nothing reads it from the network: a maintainer downloads a new release by hand and vendors it with `node scripts/attack-update.mjs --file`, which checks the pinned SHA-256.",
  "",
];
for (const d of dirs) {
  const pkg = readJson(join(ROOT, d, "package.json"));
  lines.push(`## ${pkg.name} (\`${d === "." ? "repository root" : d}\`)`, "");
  let any = false;
  for (const [key, label] of [["dependencies", "Runtime"], ["devDependencies", "Development"]]) {
    const deps = Object.entries(pkg[key] ?? {}).sort(([a], [b]) => a.localeCompare(b));
    if (!deps.length) continue;
    any = true;
    lines.push(`### ${label}`, "", "| Package | Version | License | Why |", "| --- | --- | --- | --- |");
    for (const [n, r] of deps) { const i = installed(d, n, r); lines.push(`| \`${n}\` | ${cell(i.version)} | ${cell(i.license)} | ${cell(why(n))} |`); }
    lines.push("");
  }
  const req = join(ROOT, d, "requirements.txt");
  if (existsSync(req)) {
    any = true;
    lines.push("### Python (`requirements.txt`)", "", "| Package | Version | License | Why |", "| --- | --- | --- | --- |");
    for (const l of readFileSync(req, "utf8").split("\n").map((x) => x.trim()).filter((x) => x && !x.startsWith("#")).sort()) {
      const m = /^([A-Za-z0-9_.-]+)\s*==\s*([^\s;]+)/.exec(l);
      if (!m) throw new Error(`gen-deps: cannot read pin "${l}" in ${d}/requirements.txt (use name==version)`);
      if (!PY_LICENSE[m[1]]) missing.push(`${m[1]} (license)`);
      lines.push(`| \`${m[1]}\` | ${m[2]} | ${PY_LICENSE[m[1]] ?? "UNKNOWN"} | ${cell(why(m[1]))} |`);
    }
    lines.push("");
  }
  if (!any) lines.push("No dependencies.", "");
}
// GitHub Actions used by the workflows, each pinned to a full commit SHA (the repo-hygiene test enforces the pin).
const WF = join(ROOT, ".github", "workflows");
const actions = new Map();
for (const f of (existsSync(WF) ? readdirSync(WF) : []).filter((x) => /\.ya?ml$/.test(x)).sort()) {
  for (const m of readFileSync(join(WF, f), "utf8").matchAll(/uses:\s*([^\s@#]+)@([^\s#]+)(?:\s*#\s*(\S+))?/g)) {
    const key = `${m[1]}@${m[2]}`;
    const a = actions.get(key) ?? { name: m[1], sha: m[2], tag: m[3] ?? "", files: new Set() };
    a.files.add(f);
    actions.set(key, a);
  }
}
if (actions.size) {
  lines.push("## GitHub Actions (`.github/workflows`)", "", "Each action is pinned to a full commit SHA; the comment after the pin in the workflow names the release tag.", "", "| Action | Pinned commit | Tag | License | Used in | Why |", "| --- | --- | --- | --- | --- | --- |");
  for (const a of [...actions.values()].sort((x, y) => x.name.localeCompare(y.name) || x.sha.localeCompare(y.sha))) {
    const repo = a.name.split("/").slice(0, 2).join("/");
    if (!WHY_ACTION[a.name]) missing.push(`${a.name} (action)`);
    if (!ACTION_LICENSE[repo]) missing.push(`${repo} (action license)`);
    lines.push(`| \`${a.name}\` | \`${a.sha}\` | ${cell(a.tag || "(none)")} | ${ACTION_LICENSE[repo] ?? "UNKNOWN"} | ${[...a.files].map((x) => `\`${x}\``).join(", ")} | ${cell(WHY_ACTION[a.name] ?? "(missing: add a line in scripts/gen-deps.mjs)")} |`);
  }
  lines.push("");
}

// Tools CI installs with pip, each pinned by version and wheel hash in .github/<tool>/requirements.txt.
const GH = join(ROOT, ".github");
const ciTools = [];
for (const d of (existsSync(GH) ? readdirSync(GH, { withFileTypes: true }) : []).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
  const req = join(GH, d, "requirements.txt");
  if (!existsSync(req)) continue;
  const text = readFileSync(req, "utf8");
  for (const m of text.matchAll(/^([A-Za-z0-9_.-]+)==([^\s\\]+)/gm)) {
    if (!/--hash=sha256:[0-9a-f]{64}/.test(text)) throw new Error(`gen-deps: .github/${d}/requirements.txt must pin ${m[1]} with --hash=sha256:...`);
    ciTools.push({ name: m[1], version: m[2], file: `.github/${d}/requirements.txt` });
  }
}
if (ciTools.length) {
  lines.push("## CI tools (`.github/*/requirements.txt`)", "", "Installed by a workflow with `pip install --require-hashes`, so the version and the wheel's SHA-256 are both pinned.", "", "| Tool | Version | License | Pinned in | Why |", "| --- | --- | --- | --- | --- |");
  for (const t of ciTools) {
    if (!WHY_CI_TOOL[t.name]) missing.push(`${t.name} (CI tool)`);
    if (!CI_TOOL_LICENSE[t.name]) missing.push(`${t.name} (CI tool license)`);
    lines.push(`| \`${t.name}\` | ${t.version} | ${CI_TOOL_LICENSE[t.name] ?? "UNKNOWN"} | \`${t.file}\` | ${cell(WHY_CI_TOOL[t.name] ?? "(missing: add a line in scripts/gen-deps.mjs)")} |`);
  }
  lines.push("");
}

// Base images in the Dockerfile, each pinned by digest (Dependabot proposes digest updates).
const DOCKERFILE = join(ROOT, "Dockerfile");
if (existsSync(DOCKERFILE)) {
  const froms = [...readFileSync(DOCKERFILE, "utf8").matchAll(/^FROM\s+(\S+)(?:\s+AS\s+(\S+))?/gim)];
  if (froms.length) {
    lines.push("## Container base images (`Dockerfile`)", "", "Each base image is pinned by digest; the tag is for reading only.", "", "| Image | Tag | Digest | Stage | License | Why |", "| --- | --- | --- | --- | --- | --- |");
    for (const [, ref, stage] of froms) {
      const m = /^([^:@]+):([^@]+)@(sha256:[0-9a-f]{64})$/.exec(ref);
      if (!m) throw new Error(`gen-deps: Dockerfile FROM ${ref} must be pinned as name:tag@sha256:<digest>`);
      if (!WHY_IMAGE[m[1]]) missing.push(`${m[1]} (image)`);
      if (!IMAGE_LICENSE[m[1]]) missing.push(`${m[1]} (image license)`);
      lines.push(`| \`${m[1]}\` | ${m[2]} | \`${m[3]}\` | ${stage ?? "final"} | ${cell(IMAGE_LICENSE[m[1]] ?? "UNKNOWN")} | ${cell(WHY_IMAGE[m[1]] ?? "(missing: add a line in scripts/gen-deps.mjs)")} |`);
    }
    lines.push("");
  }
}

// Security overrides from pnpm-workspace.yaml (the "overrides:" block). The lockfile-floors test checks the result.
const WS = join(ROOT, "pnpm-workspace.yaml");
const overrides = [];
if (existsSync(WS)) {
  let inBlock = false;
  for (const l of readFileSync(WS, "utf8").split("\n")) {
    if (/^\S/.test(l)) { inBlock = /^overrides:\s*$/.test(l); continue; }
    const m = inBlock && /^\s+'?([^':#]+?)'?:\s*(\S+)/.exec(l);
    if (m) overrides.push({ sel: m[1].trim(), range: m[2] });
  }
}
if (overrides.length) {
  lines.push("## Security overrides (`pnpm-workspace.yaml`)", "", "Each override forces a fixed version past a parent that pins a vulnerable one, and is scoped to that parent only (`parent>child`). Remove an override once the parent moves past the pin. `packages/proxy/test/lockfile-floors.test.ts` fails if a flagged version returns to `pnpm-lock.yaml`.", "", "| Override | Forced range | Why |", "| --- | --- | --- |");
  for (const o of overrides) {
    if (!WHY_OVERRIDE[o.sel]) missing.push(`${o.sel} (override)`);
    lines.push(`| \`${o.sel}\` | ${cell(o.range)} | ${cell(WHY_OVERRIDE[o.sel] ?? "(missing: add a line in scripts/gen-deps.mjs)")} |`);
  }
  lines.push("");
}

// The FastAPI example's CI install file (pip --require-hashes) must pin each requirements.txt package to the same version.
const pyReq = join(ROOT, "examples", "fastapi", "requirements.txt");
const pyLock = join(ROOT, "examples", "fastapi", "requirements.lock");
if (existsSync(pyReq) && existsSync(pyLock)) {
  // Package names compare per PEP 503 (case and runs of "-", "_", "." do not matter); versions compare as exact text.
  const norm = (n) => n.toLowerCase().replace(/[-_.]+/g, "-");
  const pin = (l) => /^([A-Za-z0-9_.-]+)\s*==\s*([^\s;\\]+)/.exec(l.trim());
  const locked = new Map();
  for (const l of readFileSync(pyLock, "utf8").split("\n")) { const m = pin(l); if (m) locked.set(norm(m[1]), m[2]); }
  for (const l of readFileSync(pyReq, "utf8").split("\n").map((x) => x.trim()).filter((x) => x && !x.startsWith("#"))) {
    const m = pin(l);
    if (m && locked.get(norm(m[1])) !== m[2]) {
      console.error(`gen-deps: examples/fastapi/requirements.lock does not pin ${m[1]}==${m[2]}. Regenerate it (see examples/fastapi/README.md).`);
      process.exit(1);
    }
  }
}

const text = lines.join("\n").replace(/\n+$/, "\n");

if (missing.length) { console.error(`gen-deps: no entry for ${[...new Set(missing)].join(", ")}. Add one in scripts/gen-deps.mjs.`); process.exit(1); }
if (process.argv.includes("--check")) {
  const now = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  if (now !== text) { console.error("gen-deps: DEPENDENCIES.md is stale. Run: node scripts/gen-deps.mjs"); process.exit(1); }
  console.log("gen-deps: DEPENDENCIES.md is up to date.");
} else {
  writeFileSync(OUT, text);
  console.log(`gen-deps: wrote DEPENDENCIES.md (${dirs.length} packages).`);
}
