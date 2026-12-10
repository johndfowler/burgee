import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
type Case = { label: string; command: string; why: string };
const { parseHeldoutTsv, unquoteField } = (await import(pathToFileURL(resolve(root, "scripts/lib/heldout-tsv.mjs")).href)) as {
  parseHeldoutTsv: (text: string) => Case[];
  unquoteField: (field: string) => string;
};
const tracked = execFileSync("git", ["ls-files", "heldout/*.tsv"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);

describe("held-out case files (heldout/*.tsv)", () => {
  it("reads a quoted field the RFC 4180 way and leaves plain fields alone", () => {
    expect(unquoteField('"git commit -m ""fix typo"""')).toBe('git commit -m "fix typo"');
    expect(unquoteField("cat .env")).toBe("cat .env");
    expect(parseHeldoutTsv('label\tcommand\twhy\n# comment\t\t\nrisky\t"psql ""$DATABASE_URL"" -c \'DROP TABLE users;\'"\tdrop prod table\n')).toEqual([
      { label: "risky", command: "psql \"$DATABASE_URL\" -c 'DROP TABLE users;'", why: "drop prod table" },
    ]);
  });

  it("keeps every tracked case file renderable on GitHub: three fields per case, every double quote inside a quoted field", () => {
    expect(tracked.length).toBeGreaterThan(0);
    for (const file of tracked) {
      const lines = readFileSync(resolve(root, file), "utf8").split("\n").filter(Boolean);
      expect(lines[0], `${file}: header row`).toBe("label\tcommand\twhy");
      for (const line of lines) {
        const fields = line.split("\t");
        expect(fields, `${file}: every row needs three columns for GitHub's table view: ${line}`).toHaveLength(3);
        if (line.startsWith("#")) {
          expect(line, `${file}: a comment line with a double quote breaks GitHub's table view`).not.toContain('"');
          continue;
        }
        for (const f of fields) {
          if (!f.includes('"')) continue;
          expect(f, `${file}: ${f}`).toMatch(/^"(?:[^"]|"")*"$/);
        }
      }
      for (const c of parseHeldoutTsv(readFileSync(resolve(root, file), "utf8"))) {
        expect(["risky", "safe"], `${file}: ${c.command}`).toContain(c.label);
        expect(c.command.length, `${file}: empty command`).toBeGreaterThan(0);
      }
    }
  });
});
