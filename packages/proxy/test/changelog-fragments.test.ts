import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// scripts/changelog.mjs: every pull request adds a fragment under changes/unreleased/; the release assembles them.

const root = resolve(import.meta.dirname, "../../..");
const script = resolve(root, "scripts/changelog.mjs");

type Fragment = { name: string; section: string; body: string };
type Lib = {
  SECTIONS: string[];
  parseFragment: (text: string, name?: string) => { section: string; body: string };
  readFragments: (dir: string) => Fragment[];
  buildSection: (fragments: Fragment[], version: string, date: string, intro?: string) => string;
  insertSection: (changelog: string, section: string) => string;
};
const lib = (await import(pathToFileURL(script).href)) as Lib;

describe("changelog fragments", () => {
  it("every fragment in changes/unreleased is valid (the CI gate)", () => {
    const r = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  it("parses a fragment and refuses bad ones", () => {
    expect(lib.parseFragment("---\nsection: Fixed\n---\n- **A.** b\n")).toEqual({ section: "Fixed", body: "- **A.** b" });
    expect(() => lib.parseFragment("- no header\n")).toThrow(/header/);
    expect(() => lib.parseFragment("---\nsection: Misc\n---\n- a\n")).toThrow(/not one of/);
    expect(() => lib.parseFragment("---\nsection: Fixed\npr: 1\n---\n- a\n")).toThrow(/unknown header key/);
    expect(() => lib.parseFragment("---\nsection: Fixed\n---\n\n")).toThrow(/empty/);
    expect(() => lib.parseFragment("---\nsection: Fixed\n---\nplain text\n")).toThrow(/list items/);
    expect(() => lib.parseFragment("---\nsection: Fixed\n---\n- a\n### b\n")).toThrow(/headings/);
    expect(() => lib.parseFragment("---\nsection: Fixed\n---\n- a <!-- x -->\n")).toThrow(/HTML comments/);
    expect(() => lib.parseFragment("---\nsection: Fixed\n---\n- a\u202Eb\n")).toThrow(/Unicode/);
  });

  it("orders sections with 'Read before you upgrade' first and items by file name", () => {
    const dir = mkdtempSync(join(tmpdir(), "frag-"));
    writeFileSync(join(dir, "b-fix.md"), "---\nsection: Fixed\n---\n- **B.** fixed\n");
    writeFileSync(join(dir, "a-fix.md"), "---\nsection: Fixed\n---\n- **A.** fixed\n");
    writeFileSync(join(dir, "z-read.md"), "---\nsection: Read before you upgrade\n---\n- **Z.** read\n");
    writeFileSync(join(dir, ".gitkeep"), "");
    const frags = lib.readFragments(dir);
    expect(frags.map((f) => f.name)).toEqual(["a-fix.md", "b-fix.md", "z-read.md"]);
    const out = lib.buildSection(frags, "1.0.0", "2026-12-15", "Intro line.");
    expect(out).toBe(
      "## 1.0.0 (2026-12-15)\n\nIntro line.\n\n### Read before you upgrade\n\n- **Z.** read\n\n### Fixed\n\n- **A.** fixed\n- **B.** fixed\n",
    );
    expect(() => lib.buildSection(frags, "1.0", "2026-12-15")).toThrow(/X\.Y\.Z/);
    expect(() => lib.buildSection(frags, "1.0.0", "12/15/2026")).toThrow(/YYYY-MM-DD/);
  });

  it("refuses a badly named fragment file", () => {
    const dir = mkdtempSync(join(tmpdir(), "frag-"));
    writeFileSync(join(dir, "Bad Name.md"), "---\nsection: Fixed\n---\n- a\n");
    expect(() => lib.readFragments(dir)).toThrow(/lowercase/);
  });

  it("inserts the release above the newest release heading", () => {
    const cl = "# Changelog\n\nIntro.\n\n## 0.9.0 (2026-12-14)\n\n- old\n";
    expect(lib.insertSection(cl, "## 1.0.0 (2026-12-15)\n\n- new\n")).toBe(
      "# Changelog\n\nIntro.\n\n## 1.0.0 (2026-12-15)\n\n- new\n\n## 0.9.0 (2026-12-14)\n\n- old\n",
    );
  });

  it("--assemble writes the section and removes the fragments, in a copy of the repo layout", () => {
    const tmp = mkdtempSync(join(tmpdir(), "frag-repo-"));
    mkdirSync(join(tmp, "scripts"));
    mkdirSync(join(tmp, "changes", "unreleased"), { recursive: true });
    copyFileSync(script, join(tmp, "scripts", "changelog.mjs"));
    writeFileSync(join(tmp, "CHANGELOG.md"), "# Changelog\n\n## 0.9.0 (2026-12-14)\n\n- old\n");
    writeFileSync(join(tmp, "changes", "unreleased", "x.md"), "---\nsection: Added\n---\n- **X.** new\n");
    const run = (...a: string[]) => spawnSync(process.execPath, [join(tmp, "scripts", "changelog.mjs"), ...a], { encoding: "utf8" });
    expect(run("--assemble", "1.0.0", "--date", "2026-12-15").status).toBe(0);
    expect(readFileSync(join(tmp, "CHANGELOG.md"), "utf8")).toBe(
      "# Changelog\n\n## 1.0.0 (2026-12-15)\n\n### Added\n\n- **X.** new\n\n## 0.9.0 (2026-12-14)\n\n- old\n",
    );
    expect(existsSync(join(tmp, "changes", "unreleased", "x.md"))).toBe(false);
    // A second assemble of the same version is refused.
    writeFileSync(join(tmp, "changes", "unreleased", "y.md"), "---\nsection: Added\n---\n- **Y.** new\n");
    expect(run("--assemble", "1.0.0", "--date", "2026-12-15").status).toBe(1);
  });
});
