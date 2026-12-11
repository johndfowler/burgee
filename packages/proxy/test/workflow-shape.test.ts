import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Shape checks on .github/workflows, read as text (no YAML dependency). Each check pins a control so a later
// change cannot quietly undo it.

const root = resolve(import.meta.dirname, "../../..");
const dir = resolve(root, ".github/workflows");
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();

type Job = { name: string; text: string };

/** The jobs of a workflow: each two-space key under "jobs:", with the text up to the next one. */
function jobsOf(text: string): Job[] {
  const at = text.search(/^jobs:\s*$/m);
  if (at < 0) return [];
  const body = text.slice(at).split("\n").slice(1);
  const jobs: Job[] = [];
  for (const line of body) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) jobs.push({ name: m[1]!, text: "" });
    else if (/^\S/.test(line)) break;
    else if (jobs.length) jobs[jobs.length - 1]!.text += `${line}\n`;
  }
  return jobs;
}

/** The scopes a job asks for with write access, from its own "permissions:" block. */
function writeScopes(job: Job): string[] {
  return [...job.text.matchAll(/^ {6}([a-z-]+):\s*write\b/gm)].map((m) => m[1]!);
}

const SIGNING = ["id-token", "attestations"];

describe("workflow shape: release privileges", () => {
  const release = readFileSync(resolve(dir, "release.yml"), "utf8");
  const jobs = jobsOf(release);

  it("reads the release jobs", () => {
    expect(jobs.map((j) => j.name)).toEqual(["build", "publish"]);
  });

  it("grants nothing at the top level of release.yml", () => {
    expect(release).toMatch(/^permissions:\s*\{\}\s*$/m);
  });

  it("runs install, build, and test only in a job with no write or signing scope", () => {
    for (const job of jobs) {
      const runsThirdPartyCode = /pnpm install|npm (?:ci|install)|run: pnpm|actions\/checkout@/.test(job.text);
      if (runsThirdPartyCode) expect(writeScopes(job), `${job.name} checks out or installs and must stay read-only`).toEqual([]);
    }
  });

  it("keeps signing and contents: write in the publish job only, which needs build", () => {
    for (const job of jobs) {
      const scopes = writeScopes(job);
      if (job.name === "publish") {
        expect(scopes.sort()).toEqual(["attestations", "contents", "id-token"]);
        expect(job.text).toMatch(/^ {4}needs: build\s*$/m);
        expect(job.text).not.toMatch(/actions\/checkout@|pnpm |npm |npx /);
        expect(job.text).toMatch(/sha256sum -c SHA256SUMS/);
      } else {
        expect(scopes.filter((s) => SIGNING.includes(s) || s === "contents"), job.name).toEqual([]);
      }
    }
  });

  it("gives no other workflow a signing scope except Scorecard's id-token for publishing results", () => {
    for (const f of files.filter((x) => x !== "release.yml")) {
      for (const job of jobsOf(readFileSync(resolve(dir, f), "utf8"))) {
        const scopes = writeScopes(job).filter((s) => SIGNING.includes(s));
        expect(scopes, `${f} ${job.name}`).toEqual(f === "scorecard.yml" ? ["id-token"] : []);
      }
    }
  });

  it("parses a job block (self-test)", () => {
    const sample = "on: push\njobs:\n  a:\n    permissions:\n      contents: write\n    steps: []\n  b:\n    steps: []\n";
    const parsed = jobsOf(sample);
    expect(parsed.map((j) => j.name)).toEqual(["a", "b"]);
    expect(writeScopes(parsed[0]!)).toEqual(["contents"]);
    expect(writeScopes(parsed[1]!)).toEqual([]);
  });
});
