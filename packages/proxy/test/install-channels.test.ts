import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The container image and the Homebrew formula: the Dockerfile keeps its pins and its unprivileged user, and the
// formula generator fills every placeholder with the right version and checksums.

const root = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("Dockerfile", () => {
  const text = read("Dockerfile");
  const froms = [...text.matchAll(/^FROM\s+(\S+)/gm)].map((m) => m[1]!);

  it("is multi-stage and pins every base image by digest", () => {
    expect(froms.length).toBeGreaterThanOrEqual(2);
    for (const f of froms) expect(f, f).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
  });

  it("runs as an unprivileged numeric user, with the burgee command as the entrypoint", () => {
    const final = text.slice(text.lastIndexOf("\nFROM "));
    expect(final).toMatch(/^USER 65532:65532$/m);
    expect(final).not.toMatch(/^USER\s+(?:0|root)\b/m);
    expect(final).toMatch(/^ENTRYPOINT \["\/nodejs\/bin\/node", "\/app\/dist\/cli\.js"\]$/m);
    expect(final).not.toMatch(/^RUN\b/m);
  });

  it("downloads nothing while building", () => {
    expect(text).not.toMatch(/^ADD\s/m);
    expect(text).not.toMatch(/^RUN\b[^\n]*\b(?:curl|wget|npm (?:i|ci|install)|pnpm|apt-get|apk)\b/m);
  });

  it("sends only the deploy output and the license as build context", () => {
    expect(read(".dockerignore").split("\n").filter((l) => l && !l.startsWith("#"))).toEqual(["*", "!.image/burgee", "!LICENSE"]);
  });
});

describe("Homebrew formula generator", () => {
  const gen = resolve(root, "packaging/homebrew/gen-formula.mjs");

  it("fills the version and both tarballs' SHA-256 from the files", () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-formula-"));
    try {
      writeFileSync(join(dir, "johndfowler-burgee-9.8.7.tgz"), "gate");
      writeFileSync(join(dir, "johndfowler-burgee-core-9.8.7.tgz"), "core");
      const out = execFileSync(process.execPath, [gen, "--version", "9.8.7", "--dir", dir], { encoding: "utf8" });
      const sha = (s: string) => createHash("sha256").update(s).digest("hex");
      expect(out).toContain('url "https://github.com/johndfowler/burgee/releases/download/v9.8.7/johndfowler-burgee-9.8.7.tgz"');
      expect(out).toContain(`sha256 "${sha("gate")}"`);
      expect(out).toContain('url "https://github.com/johndfowler/burgee/releases/download/v9.8.7/johndfowler-burgee-core-9.8.7.tgz"');
      expect(out).toContain(`sha256 "${sha("core")}"`);
      expect(out).toMatch(/^class Burgee < Formula$/m);
      expect(out).toMatch(/^ {2}depends_on "node"$/m);
      expect(out).toMatch(/^ {2}license "MIT"$/m);
      expect(out).not.toMatch(/\{\{|\}\}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses a bad version or checksum", async () => {
    const { renderFormula } = (await import(gen)) as { renderFormula: (o: Record<string, string>) => string };
    const ok = "a".repeat(64);
    expect(() => renderFormula({ version: "1.2", gateSha256: ok, coreSha256: ok })).toThrow(/not a version/);
    expect(() => renderFormula({ version: "1.2.3", gateSha256: "abc", coreSha256: ok })).toThrow(/64 hex/);
    expect(() => renderFormula({ version: "1.2.3", gateSha256: ok, coreSha256: ok, template: "{{OTHER}}" })).toThrow(/placeholder/);
  });

  it("installs both tarballs in one npm command, with install scripts off", () => {
    const t = read("packaging/homebrew/burgee.rb.template");
    expect(t).toMatch(/"npm", "install", "--global", "--prefix=#\{libexec\}"[\s\S]*"--ignore-scripts"[\s\S]*core\.cached_download, cached_download/);
  });
});
