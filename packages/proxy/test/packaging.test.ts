import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { mappingTable } from "../src/core/index.js";
import { DEFAULT_REMOTE_URL } from "../src/config.js";

const root = resolve(import.meta.dirname, "../../..");

describe("Vercel Agent Plugin and Agent Skills packaging", () => {
  it("ships valid plugin manifests and MCP configs pointing to the deterministic scorer", () => {
    for (const rel of ["plugin.json", ".claude-plugin/plugin.json", "mcp.json", ".mcp.json"]) {
      const full = resolve(root, rel);
      expect(existsSync(full), rel).toBe(true);
      JSON.parse(readFileSync(full, "utf8"));
    }

    const plugin = JSON.parse(readFileSync(resolve(root, "plugin.json"), "utf8"));
    const claudePlugin = JSON.parse(readFileSync(resolve(root, ".claude-plugin/plugin.json"), "utf8"));
    expect(plugin.name).toBe("burgee");
    expect(plugin.license).toBe("MIT");
    expect(plugin.author.name).toBe("John D. Fowler");
    expect(claudePlugin.name).toBe("burgee");

    for (const rel of ["mcp.json", ".mcp.json"]) {
      const mcp = JSON.parse(readFileSync(resolve(root, rel), "utf8"));
      expect(mcp.mcpServers["burgee-blast-radius"]).toEqual({
        type: "http",
        url: DEFAULT_REMOTE_URL,
      });
    }
  });

  it("includes SKILL.md frontmatter and keeps skills/burgee/references/signals.md synced with mappingTable()", () => {
    const skillMd = readFileSync(resolve(root, "skills/burgee/SKILL.md"), "utf8");
    expect(skillMd.startsWith("---\n")).toBe(true);
    expect(skillMd).toContain("name: burgee");
    expect(skillMd).toContain("No model ever decides a tier.");

    const signalsMd = readFileSync(resolve(root, "skills/burgee/references/signals.md"), "utf8");
    expect(signalsMd).toContain(mappingTable());
  });
});

// The two packages a release ships as tarballs (.github/workflows/release.yml). Packs each with
// `pnpm pack`, the same command the release uses, and reads the tarball itself.
describe("release tarball contents (pnpm pack)", () => {
  const packages = [
    { dir: "packages/core", name: "@johndfowler/burgee-core" },
    { dir: "packages/proxy", name: "@johndfowler/burgee" },
  ] as const;

  for (const pkg of packages) {
    it(`${pkg.name} packs README.md and LICENSE, and no workspace: dependency`, () => {
      const dest = mkdtempSync(join(tmpdir(), "burgee-pack-"));
      try {
        const out = execFileSync("pnpm", ["pack", "--json", "--pack-destination", dest], {
          cwd: resolve(root, pkg.dir),
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        });
        const report = JSON.parse(out.slice(out.indexOf("{"))) as { name: string; filename: string };
        expect(report.name).toBe(pkg.name);
        const tarball = resolve(dest, report.filename.split("/").pop()!);
        const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).split("\n");
        expect(listing, `${pkg.name} tarball`).toContain("package/README.md");
        expect(listing, `${pkg.name} tarball`).toContain("package/LICENSE");

        const readme = execFileSync("tar", ["-xzOf", tarball, "package/README.md"], { encoding: "utf8" });
        expect(readme).toContain(pkg.name);
        expect(readme).toContain("npm i -g @johndfowler/burgee");
        expect(readme).toContain("docs/VERIFY.md");

        const manifest = execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" });
        expect(manifest).not.toContain("workspace:");
      } finally {
        rmSync(dest, { recursive: true, force: true });
      }
    });
  }
});
