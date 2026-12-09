import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const distDir = resolve(import.meta.dirname, "../dist");
const siteDir = resolve(distDir, "site");
const zipPath = resolve(distDir, "burgee-drop.zip");

describe("@johndfowler/burgee-drop", () => {
  it("bundles the pure offline scorer and static assets for Vercel Drop", async () => {
    for (const file of ["index.html", "styles.css", "burgee-core.js", "sample-spans.jsonl"]) {
      expect(existsSync(resolve(siteDir, file)), file).toBe(true);
    }
    expect(existsSync(zipPath)).toBe(true);

    const mod = await import(pathToFileURL(resolve(siteDir, "burgee-core.js")).href);
    expect(mod.scoreToolCall({ kind: "read", rawInput: { path: "README.md" } }, { cwd: "/work" }).tier).toBe(1);
    expect(mod.scoreToolCall({ kind: "execute", rawInput: { command: "cat .env" } }, { cwd: "/work" }).tier).toBe(3);

    const html = readFileSync(resolve(siteDir, "index.html"), "utf8");
    expect(html).toContain("./burgee-core.js");
    expect(html).toContain("./sample-spans.jsonl");

    const listed = execFileSync(
      "python3",
      ["-c", "import sys, zipfile; print('\\n'.join(sorted(zipfile.ZipFile(sys.argv[1]).namelist())))", zipPath],
      { encoding: "utf8" },
    ).trim().split("\n");
    expect(listed).toEqual(["burgee-core.js", "index.html", "sample-spans.jsonl", "styles.css"]);
  });
});
