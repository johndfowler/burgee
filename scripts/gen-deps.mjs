// Writes DEPENDENCIES.md: every runtime and development dependency of every package in this repo, with the
// installed version, its license, and one plain line on why it is here.
//   node scripts/gen-deps.mjs           rewrite DEPENDENCIES.md
//   node scripts/gen-deps.mjs --check   exit 1 if DEPENDENCIES.md is stale (run in CI and in the test suite)
// Versions and licenses are read from each package's installed copy (pnpm install --frozen-lockfile, so they follow
// pnpm-lock.yaml). The Python example has no lockfile: its pins come from requirements.txt. The "why" lines are kept
// below; a dependency with no line fails the run, so a new dependency cannot land without one.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "DEPENDENCIES.md");

const WHY = {
  "@agentclientprotocol/sdk": "Agent Client Protocol (ACP) message types and stream framing for the gate.",
  "@ai-sdk/mcp": "Model Context Protocol (MCP) client for optional remote scoring; no model is called.",
  "@ai-sdk/react": "React hooks for the trace viewer's chat-style explanation panel.",
  "@chat-adapter/catalog": "Chat SDK adapter catalog for tier 2 approvals in the viewer.",
  "@chat-adapter/slack": "Chat SDK Slack adapter for tier 2 approvals in the viewer.",
  "@chat-adapter/state-memory": "In-memory state store for Chat SDK approvals in the viewer.",
  "@chat-adapter/web": "Chat SDK web adapter for tier 2 approvals in the viewer.",
  "@flags-sdk/vercel": "Feature flag provider for the viewer's runtime switches.",
  "@johndfowler/burgee": "The burgee gate itself (workspace package).",
  "@johndfowler/burgee-core": "The shared scoring core (workspace package).",
  "@modelcontextprotocol/server": "MCP server library for the xmcp example.",
  "@opentelemetry/api": "OpenTelemetry tracing interface: one span per decision.",
  "@opentelemetry/core": "OpenTelemetry helpers used by the trace file exporter.",
  "@opentelemetry/sdk-trace-base": "OpenTelemetry tracer and exporters for decision spans.",
  "@sveltejs/adapter-vercel": "Deploys the SvelteKit example.",
  "@sveltejs/kit": "SvelteKit framework for the SvelteKit example.",
  "@sveltejs/vite-plugin-svelte": "Builds Svelte components in the SvelteKit example.",
  "@tanstack/react-router": "Routing for the TanStack Start example.",
  "@tanstack/react-start": "TanStack Start framework for its example.",
  "@types/node": "Type definitions for Node.js, for type checking.",
  "@types/react": "Type definitions for React, for type checking.",
  "@types/react-dom": "Type definitions for React DOM, for type checking.",
  "@ui-sdk/core": "Base styles for the viewer's interface components, and what @ui-sdk/react builds on.",
  "@ui-sdk/react": "React bindings for the trace viewer's interface components.",
  "@vercel/analytics": "Page view analytics for the viewer (URLs redacted).",
  "@vercel/config": "Typed project settings for Vercel deployments.",
  "@vercel/connect": "Signed approval tokens for the viewer's tier 2 approvals.",
  "@vercel/functions": "Serverless function helpers and custom metrics in the viewer.",
  "@vercel/otel": "OpenTelemetry setup for the viewer on Vercel.",
  "@vercel/queue": "Queue for decision and notice events from the gate.",
  "@vercel/sandbox": "Isolated sandbox for the viewer's live demo runs (off unless switched on).",
  "@vercel/sdk": "Scripted project setup (scripts/vercel-setup.ts, dry run by default).",
  "@vercel/speed-insights": "Page speed measurements for the viewer (URLs redacted).",
  "@vitejs/plugin-react": "Builds React code with Vite in the TanStack Start example.",
  "@xmcp-dev/compiler": "Compiler for the xmcp example's MCP server.",
  "ai": "AI SDK: MCP tool calls and tool fingerprint pinning for remote scoring; never chooses a tier.",
  "botid": "Bot protection on the viewer's routes that cost money.",
  "chat": "Chat SDK core for tier 2 approvals in the viewer.",
  "esbuild": "Bundles the offline scorer for the static drop site.",
  "eve": "MCP server runtime for the scorer package.",
  "flags": "Flags SDK: runtime switches in the viewer.",
  "h3": "HTTP framework for the Nitro example.",
  "jose": "JSON Web Token library listed for the xmcp example; the xmcp package lists it too.",
  "next": "Next.js framework for the trace viewer.",
  "nitro": "Nitro server framework for the Nitro example.",
  "nitropack": "Nitro build tooling used by the Nuxt and Nitro examples.",
  "nuxt": "Nuxt framework for the Nuxt example.",
  "react": "React, for the viewer and the TanStack Start example.",
  "react-dom": "React DOM rendering for the viewer and the TanStack Start example.",
  "streamdown": "Renders streamed Markdown in the viewer.",
  "svelte": "Svelte, for the SvelteKit example.",
  "turbo": "Turborepo: runs build, typecheck, and test across the workspace.",
  "typescript": "TypeScript compiler, for builds and type checking.",
  "vite": "Build tool for the Vite-based examples.",
  "vitest": "Test runner.",
  "workflow": "Workflow SDK: durable tier 2 approval waits in the viewer.",
  "xmcp": "xmcp framework for its MCP server example.",
  "zod": "Validates burgee.json and protocol messages; unknown keys are an error.",
  // Python (examples/fastapi)
  "fastapi": "FastAPI web framework for the Python example.",
  "pydantic": "Validates request bodies in the Python example.",
  "httpx": "HTTP client used by the Python example's tests.",
  "pytest": "Test runner for the Python example.",
};
/* The Python example has no lockfile or installed copy to read a license from, so its licenses are recorded here. */
const PY_LICENSE = { fastapi: "MIT", pydantic: "MIT", httpx: "BSD-3-Clause", pytest: "MIT" };

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const dirs = [".", ...["packages", "examples"].flatMap((d) => readdirSync(join(ROOT, d)).sort().map((x) => `${d}/${x}`))]
  .filter((d) => existsSync(join(ROOT, d, "package.json")));

const missing = [];
const why = (n) => { if (!WHY[n]) missing.push(n); return WHY[n] ?? "(missing: add a line in scripts/gen-deps.mjs)"; };
const cell = (s) => String(s).replace(/\|/g, "\\|");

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
  "This file is generated by [`scripts/gen-deps.mjs`](scripts/gen-deps.mjs) from each `package.json` and the installed packages (which follow `pnpm-lock.yaml`). Do not edit it by hand: run `node scripts/gen-deps.mjs`. Continuous integration and the test suite run `node scripts/gen-deps.mjs --check`, which fails when this file is stale.",
  "",
  "`@johndfowler/burgee-core` has no runtime dependencies. Scoring never needs the network or a model.",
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
