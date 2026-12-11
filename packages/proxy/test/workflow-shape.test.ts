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

/** The lines of every `run:` script in a workflow (the run: line itself and its indented block). */
function runLines(text: string): string[] {
  const out: string[] = [];
  let indent = -1;
  for (const line of text.split("\n")) {
    const lead = line.length - line.trimStart().length;
    if (indent >= 0 && (line.trim() === "" || lead > indent)) {
      out.push(line);
      continue;
    }
    indent = -1;
    const m = /^( *)(?:- )?run:/.exec(line);
    if (m) {
      indent = m[1]!.length;
      out.push(line);
    }
  }
  return out;
}

describe("workflow shape: every workflow", () => {
  const all = files.map((f) => ({ f, text: readFileSync(resolve(dir, f), "utf8") }));

  it("includes the zizmor workflow", () => {
    expect(files).toContain("zizmor.yml");
  });

  it("uses no trigger that runs with secrets or write access on untrusted input", () => {
    for (const { f, text } of all) {
      const start = text.search(/^on:/m);
      const rest = text.slice(start + 3);
      const on = rest.slice(0, rest.search(/^\S/m));
      expect(start, f).toBeGreaterThanOrEqual(0);
      expect(on, f).not.toMatch(/\b(pull_request_target|workflow_run|issue_comment|pull_request_review_comment|discussion|discussion_comment)\b/);
    }
  });

  it("pins every action to a full commit SHA, with its release tag in a comment", () => {
    for (const { f, text } of all) {
      for (const m of text.matchAll(/^\s*(?:- )?uses:\s*(\S+)(.*)$/gm)) {
        expect(m[1], `${f}: ${m[1]}`).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/);
        expect(m[2], `${f}: ${m[1]} needs a "# vX.Y.Z" comment`).toMatch(/#\s*v\d/);
      }
    }
  });

  it("sets permissions explicitly: at the top level, and on every job when the top level grants nothing", () => {
    for (const { f, text } of all) {
      const top = /^permissions:\s*(.*)$/m.exec(text);
      expect(top, `${f} has no top-level permissions`).not.toBeNull();
      expect(top![1], f).not.toMatch(/write-all/);
      if (top![1]!.trim() === "{}") {
        for (const job of jobsOf(text)) expect(job.text, `${f} job ${job.name} has no permissions`).toMatch(/^ {4}permissions:/m);
      }
    }
  });

  it("keeps event data out of run: scripts, credentials out of checkouts, and jobs on GitHub-hosted runners", () => {
    for (const { f, text } of all) {
      for (const line of runLines(text)) {
        expect(line, `${f}: pass event data to run: through env:`).not.toMatch(/\$\{\{\s*github\.(event|head_ref)/);
      }
      for (const job of jobsOf(text)) {
        expect(job.text, `${f} ${job.name}`).not.toMatch(/runs-on:.*self-hosted/);
        const checkouts = job.text.match(/uses: actions\/checkout@/g)?.length ?? 0;
        const kept = job.text.match(/persist-credentials: false/g)?.length ?? 0;
        expect(kept, `${f} ${job.name}: every checkout sets persist-credentials: false`).toBeGreaterThanOrEqual(checkouts);
      }
    }
  });

  it("restores no dependency cache in the release build", () => {
    const release = readFileSync(resolve(dir, "release.yml"), "utf8");
    expect(release).not.toMatch(/^\s+cache:/m);
    const setups = release.match(/uses: actions\/setup-node@/g)?.length ?? 0;
    expect(setups).toBeGreaterThan(0);
    expect(release.match(/package-manager-cache: false/g)?.length ?? 0).toBe(setups);
  });

  it("finds event data in a run: script (self-test)", () => {
    const bad = "jobs:\n  a:\n    steps:\n      - run: |\n          echo hi\n          echo \"${{ github.event.pull_request.title }}\"\n      - name: ok\n        env:\n          T: ${{ github.event.pull_request.title }}\n";
    const lines = runLines(bad);
    expect(lines.some((l) => l.includes("github.event"))).toBe(true);
    expect(lines.some((l) => l.includes("T: "))).toBe(false);
  });
});
