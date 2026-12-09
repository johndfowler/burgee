import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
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
