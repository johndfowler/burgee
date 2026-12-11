import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Name confusion and provenance docs: the official-sources text stays in place, every verify command in the docs
// pins the workflow file and the tag, and every package that could be published keeps the scoped name and the
// repository URL npm trusted publishing needs.

const root = resolve(import.meta.dirname, "../../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("official sources and provenance docs", () => {
  for (const file of ["README.md", "SECURITY.md"]) {
    it(`${file} names the official sources and warns that unscoped npm burgee is another project`, () => {
      const text = read(file);
      expect(text).toMatch(/^## Official sources$|^### Official sources$/m);
      expect(text).toContain("github.com/johndfowler/burgee");
      expect(text).toContain("`@johndfowler/burgee`");
      expect(text).toMatch(/`npm i burgee` and `npx burgee` install an unrelated project/);
      expect(text).toMatch(/outside github\.com/);
    });
  }

  for (const file of ["README.md", "SECURITY.md", "docs/VERIFY.md"]) {
    it(`${file}: every gh attestation verify pins the signer workflow, the tag, and GitHub-hosted runners`, () => {
      // Commands inside fenced code blocks only, with backslash line continuations joined.
      const blocks = [...read(file).matchAll(/```[a-z]*\n([\s\S]*?)```/g)].map((m) => m[1]!.replace(/\\\n\s*/g, " "));
      const commands = blocks.flatMap((b) => b.split("\n")).filter((l) => l.includes("gh attestation verify "));
      expect(commands.length, `${file} has no verify command`).toBeGreaterThan(0);
      for (const c of commands) {
        expect(c, c).toContain("--repo johndfowler/burgee");
        expect(c, c).toContain("--signer-workflow johndfowler/burgee/.github/workflows/release.yml");
        expect(c, c).toMatch(/--source-ref refs\/tags\/vX\.Y\.Z/);
        expect(c, c).toContain("--deny-self-hosted-runners");
      }
    });
  }

  it("docs/VERIFY.md checks that the built commit is on main and names the account-takeover limit", () => {
    const verify = read("docs/VERIFY.md");
    expect(verify).toContain("sourceRepositoryDigest");
    expect(verify).toMatch(/repos\/johndfowler\/burgee\/compare\/main\.\.\./);
    expect(verify).toMatch(/maintainer's account was not taken over/);
  });

  it("every package that is not private is scoped @johndfowler/ and points at this repository", () => {
    const dirs = ["packages", "examples"].flatMap((d) => readdirSync(resolve(root, d)).map((x) => `${d}/${x}`));
    let publishable = 0;
    for (const d of dirs) {
      const f = resolve(root, d, "package.json");
      if (!existsSync(f)) continue;
      const pkg = JSON.parse(readFileSync(f, "utf8")) as { name: string; private?: boolean; repository?: { url?: string } };
      if (pkg.private) continue;
      publishable++;
      expect(pkg.name, d).toMatch(/^@johndfowler\//);
      expect(pkg.repository?.url, d).toBe("git+https://github.com/johndfowler/burgee.git");
    }
    expect(publishable).toBeGreaterThan(0);
  });
});
