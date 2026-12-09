import { existsSync, readdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");

function walkFiles(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return [];
  const skip = new Set(["node_modules", "dist", ".next", ".nuxt", ".output", ".svelte-kit", ".turbo", ".nitro", ".vercel", ".venv", ".xmcp", ".workflow", "assets", "__pycache__"]);
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("repository hygiene and COVERAGE.md integrity", () => {
  it("keeps DEPENDENCIES.md in step with every package.json (scripts/gen-deps.mjs --check)", () => {
    expect(() => execFileSync(process.execPath, [resolve(root, "scripts/gen-deps.mjs"), "--check"], { stdio: "pipe" })).not.toThrow();
  });

  it("pins every GitHub Action in .github/workflows to a 40-character commit SHA", () => {
    const workflowFiles = walkFiles(resolve(root, ".github/workflows"), [".yml", ".yaml"]);
    expect(workflowFiles.length).toBeGreaterThan(0);

    for (const file of workflowFiles) {
      const content = readFileSync(file, "utf8");
      const uses = [...content.matchAll(/uses:\s*([^\s#]+)/g)].map((m) => m[1]!);
      expect(uses.length).toBeGreaterThan(0);
      for (const spec of uses) {
        expect(spec, `${file} action ${spec}`).toMatch(/^[^@]+@[0-9a-f]{40}$/);
      }
    }
  });

  it("ships COVERAGE.md listing all 36 Vercel platform products and valid file links", () => {
    const coveragePath = resolve(root, "COVERAGE.md");
    expect(existsSync(coveragePath)).toBe(true);
    const coverage = readFileSync(coveragePath, "utf8");

    const requiredProducts = [
      "AI SDK", "AI Gateway", "Sandbox", "Workflows", "Connect", "Passport", "eve",
      "CI/CD", "Content Delivery", "Fluid Compute", "Observability",
      "Platform Security", "WAF", "Bot Management", "BotID",
      "Vercel Drop", "Vercel Agent", "Vercel Plugin", "Agent Skills", "Domains", "v0",
      "Next.js", "Nuxt", "SvelteKit", "Nitro", "Turborepo", "TanStack Start", "FastAPI", "xmcp",
      "Vercel SDK", "Workflow SDK", "Flags SDK", "Chat SDK", "Queues SDK", "UI SDK", "Streamdown",
    ];
    for (const product of requiredProducts) {
      expect(coverage, `Missing product in COVERAGE.md: ${product}`).toContain(`| ${product} |`);
    }

    const mdLinks = [...coverage.matchAll(/\]\((?!https?:\/\/)([^)#]+)\)/g)].map((m) => m[1]!);
    expect(mdLinks.length).toBeGreaterThan(20);
    for (const rel of mdLinks) {
      expect(existsSync(resolve(root, rel)), `Broken link in COVERAGE.md: ${rel}`).toBe(true);
    }
  });

  it("never leaks live API keys, team IDs, or hosted preview URLs in tracked source or docs", () => {
    const files = [
      resolve(root, "README.md"),
      resolve(root, "COVERAGE.md"),
      resolve(root, "CHANGELOG.md"),
      resolve(root, "SECURITY.md"),
      ...walkFiles(resolve(root, "docs"), [".md"]),
      ...walkFiles(resolve(root, "skills"), [".md"]),
      ...walkFiles(resolve(root, "packages"), [".ts", ".tsx", ".mjs", ".js", ".html"]),
      ...walkFiles(resolve(root, "examples"), [".ts", ".tsx", ".mjs", ".js", ".vue", ".svelte", ".py", ".md"]),
      ...walkFiles(resolve(root, "scripts"), [".ts", ".mjs"]),
    ];

    const secretPattern = new RegExp(
      ["vck" + "_[A-Za-z0-9]{16,}", "team" + "_[A-Za-z0-9]{10,}", ["vercel", "app"].join("\\.")].join("|"),
    );
    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(secretPattern.test(content), `Sensitive pattern found in ${file}`).toBe(false);
    }
  });
});
