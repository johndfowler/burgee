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
    expect(jobs.map((j) => j.name)).toEqual(["build", "publish", "container", "npm"]);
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

  // Each job that can write or sign: exactly the scopes it needs, after build, with no checkout, no package manager
  // beyond npm's own publish and view, and a checksum check on what build handed over.
  const ALLOWED: Record<string, string[]> = {
    publish: ["attestations", "contents", "id-token"],
    container: ["attestations", "id-token", "packages"],
    npm: ["id-token"],
  };

  it("keeps each write and signing scope in the one job that needs it, after build, with no checkout or install", () => {
    for (const job of jobs) {
      const scopes = writeScopes(job).sort();
      const allowed = ALLOWED[job.name];
      if (allowed) {
        expect(scopes, job.name).toEqual(allowed);
        expect(job.text, job.name).toMatch(/^ {4}needs: build\s*$/m);
        expect(job.text, job.name).not.toMatch(/actions\/checkout@|setup-python@|pnpm\/action-setup@/);
        // A command in command position (line start, after ; & | or $( or if/then): no pnpm, npx, or docker build, and
        // npm only as npm publish, npm view, or npm --version.
        const cmd = String.raw`(?:^\s*(?:-\s*)?(?:run:\s*)?|[;&|]\s*|\$\(\s*|\bif\s+|\bthen\s+)`;
        const banned = new RegExp(`${cmd}(?:pnpm|npx|docker\\s+build)\\b|${cmd}npm\\s+(?!publish\\b|view\\b|--version\\b)`, "m");
        for (const line of runLines(job.text)) expect(line, job.name).not.toMatch(banned);
        expect(job.text, job.name).toMatch(/sha256sum -c (?:IMAGE\.)?SHA256SUMS/);
      } else {
        expect(scopes, job.name).toEqual([]);
      }
    }
  });

  it("publishes to npm only with provenance, through trusted publishing, and only once it is switched on", () => {
    const npm = jobs.find((j) => j.name === "npm")!;
    expect(npm.text).toMatch(/^ {4}if: github\.repository == 'johndfowler\/burgee' && vars\.BURGEE_NPM_TRUSTED_PUBLISHING == 'true'\s*$/m);
    expect(npm.text).toMatch(/npm publish "[^"]+" --provenance --access public/);
    expect(npm.text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|registry-url|\$\{\{\s*secrets\./);
    expect(release).not.toMatch(/\$\{\{\s*secrets\./);
  });

  it("pushes the image only to ghcr.io/johndfowler/burgee and attests the digest it pushed", () => {
    const container = jobs.find((j) => j.name === "container")!;
    expect(container.text).toMatch(/^ {4}if: github\.repository == 'johndfowler\/burgee'\s*$/m);
    expect(container.text).toMatch(/IMAGE: ghcr\.io\/johndfowler\/burgee\s*$/m);
    expect(container.text).toMatch(/skopeo copy --digestfile digest/);
    expect(container.text).toMatch(/subject-digest: \$\{\{ steps\.push\.outputs\.digest \}\}/);
    expect(container.text).toMatch(/push-to-registry: true/);
  });

  it("keeps the registry login until the image attestation is pushed beside the image, then logs out", () => {
    // 0.5.0 logged out in the push step, so the attest step found no ghcr.io credentials.
    const container = jobs.find((j) => j.name === "container")!;
    const attest = container.text.search(/push-to-registry: true/);
    const logouts = [...container.text.matchAll(/skopeo logout\b/g)].map((m) => m.index!);
    expect(attest).toBeGreaterThan(-1);
    expect(logouts.length).toBeGreaterThan(0);
    for (const at of logouts) expect(at).toBeGreaterThan(attest);
    expect(container.text).toMatch(/skopeo login --authfile "\$HOME\/\.docker\/config\.json"|skopeo login --authfile "\$authfile"/);
    expect(container.text).toMatch(/- name: Log out of ghcr\.io\n\s+if: \$\{\{ always\(\) \}\}/);
  });

  it("attaches the Homebrew formula to the release, listed in SHA256SUMS and attested", () => {
    const build = jobs.find((j) => j.name === "build")!;
    const publish = jobs.find((j) => j.name === "publish")!;
    expect(build.text).toMatch(/gen-formula\.mjs --version "\$version" --dir release --out release\/burgee\.rb/);
    expect(build.text).toMatch(/sha256sum -- \*\.tgz \*\.cdx\.json \*\.spdx\.json burgee\.rb > SHA256SUMS/);
    expect(publish.text).toMatch(/release\/burgee\.rb/);
    expect(publish.text).toMatch(/gh release (?:upload|create) "\$TAG" [^\n]*burgee\.rb/);
  });

  it("builds the image with no network in the release build and on every pull request", () => {
    const build = jobs.find((j) => j.name === "build")!;
    expect(build.text).toMatch(/docker build --network none/);
    const ci = jobsOf(readFileSync(resolve(dir, "ci.yml"), "utf8")).find((j) => j.name === "image");
    expect(ci, "ci.yml has an image job").toBeDefined();
    expect(ci!.text).toMatch(/docker build --network none/);
    expect(ci!.text).toMatch(/docker run --rm --network none/);
    expect(ci!.text).not.toMatch(/docker push|skopeo|packages: write/);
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

describe("workflow shape: daily KEV check", () => {
  const daily = readFileSync(resolve(dir, "kev-daily.yml"), "utf8");
  const ciKev = jobsOf(readFileSync(resolve(dir, "ci.yml"), "utf8")).find((j) => j.name === "kev");
  const jobs = jobsOf(daily);
  const on = (() => {
    const rest = daily.slice(daily.search(/^on:/m) + 3);
    return rest.slice(0, rest.search(/^\S/m));
  })();

  it("runs once a day and on demand, and on nothing else", () => {
    const crons = [...on.matchAll(/cron:\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(crons).toHaveLength(1);
    // minute hour * * *: one fixed time each day.
    expect(crons[0]).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    expect(on).not.toMatch(/^ {2}(push|pull_request|release|workflow_call):/m);
  });

  it("has one read-only job that runs the same steps as the kev job in ci.yml", () => {
    expect(daily).toMatch(/^permissions:\s*\{\}\s*$/m);
    expect(jobs.map((j) => j.name)).toEqual(["kev"]);
    expect(ciKev, "ci.yml has a kev job").toBeDefined();
    const steps = (t: string) => t.slice(t.search(/^ {4}steps:/m));
    expect(steps(jobs[0]!.text)).toBe(steps(ciKev!.text));
    expect(jobs[0]!.text).toMatch(/^ {4}permissions:\n {6}contents: read\n/m);
    expect(writeScopes(jobs[0]!)).toEqual([]);
    expect(jobs[0]!.text).toMatch(/run: node scripts\/kev-check\.mjs/);
  });

  it("installs nothing and uses no secrets", () => {
    expect(daily).not.toMatch(/\$\{\{\s*secrets\./);
    expect(daily).not.toMatch(/pnpm install|npm (?:ci|install)|pip install|cache: pnpm/);
  });
});

describe("workflow shape: OSV scan", () => {
  const osv = readFileSync(resolve(dir, "osv.yml"), "utf8");
  const jobs = jobsOf(osv);
  const on = (() => {
    const rest = osv.slice(osv.search(/^on:/m) + 3);
    return rest.slice(0, rest.search(/^\S/m));
  })();

  it("runs on pull requests, on push to main, once a day, and on demand", () => {
    expect(on).toMatch(/^ {2}pull_request:\s*$/m);
    expect(on).toMatch(/^ {2}push:\n {4}branches: \[main\]\s*$/m);
    expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    const crons = [...on.matchAll(/cron:\s*"([^"]+)"/g)].map((m) => m[1]!);
    expect(crons).toHaveLength(1);
    expect(crons[0]).toMatch(/^\d{1,2} \d{1,2} \* \* \*$/);
    // Not at the same minute as the daily KEV check.
    const kev = /cron:\s*"([^"]+)"/.exec(readFileSync(resolve(dir, "kev-daily.yml"), "utf8"))![1];
    expect(crons[0]).not.toBe(kev);
  });

  it("has one read-only job that installs nothing and uses no secrets", () => {
    expect(osv).toMatch(/^permissions:\s*\{\}\s*$/m);
    expect(jobs.map((j) => j.name)).toEqual(["osv"]);
    expect(jobs[0]!.text).toMatch(/^ {4}permissions:\n {6}contents: read\n/m);
    expect(writeScopes(jobs[0]!)).toEqual([]);
    expect(osv).not.toMatch(/\$\{\{\s*secrets\./);
    expect(osv).not.toMatch(/pnpm install|npm (?:ci|install)|pip install|continue-on-error/);
  });

  it("scans every file that pins what CI installs, as a lockfile, with the ignore file", () => {
    const args = jobs[0]!.text;
    expect(args).toMatch(/uses: google\/osv-scanner-action\/osv-scanner-action@[0-9a-f]{40} # v\d/);
    expect(args).toMatch(/^\s+--config=osv-scanner\.toml$/m);
    expect(args).toMatch(/^\s+--no-resolve$/m);
    expect(args).toMatch(/^\s+--lockfile=pnpm-lock\.yaml$/m);
    expect(args).toMatch(/^\s+--lockfile=requirements\.txt:examples\/fastapi\/requirements\.lock$/m);
    for (const d of readdirSync(resolve(root, ".github"), { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== "workflows")) {
      if (readdirSync(resolve(root, ".github", d.name)).includes("requirements.txt")) {
        expect(args, `.github/${d.name}/requirements.txt is scanned`).toContain(`--lockfile=.github/${d.name}/requirements.txt`);
      }
    }
  });

  it("gives every ignored advisory an ID, an ISO 8601 end date, and a reason", () => {
    const toml = readFileSync(resolve(root, "osv-scanner.toml"), "utf8");
    const live = toml.split("\n").filter((l) => !/^\s*(#|$)/.test(l)).join("\n");
    const blocks = live.split(/^\[\[IgnoredVulns\]\]\s*$/m);
    expect(blocks[0]!.trim(), "only [[IgnoredVulns]] entries").toBe("");
    for (const b of blocks.slice(1)) {
      expect(b, "id").toMatch(/^id = "[A-Za-z0-9._-]+"\s*$/m);
      expect(b, "effectiveUntil").toMatch(/^effectiveUntil = \d{4}-\d{2}-\d{2}\s*$/m);
      expect(b, "reason").toMatch(/^reason = "[^"]{20,}"\s*$/m);
      expect(b, "no ignoreUntil (deprecated) and no entry without an end date").not.toMatch(/^ignoreUntil\b/m);
    }
  });
});

describe("workflow shape: npm registry signatures and provenance", () => {
  const job = jobsOf(readFileSync(resolve(dir, "ci.yml"), "utf8")).find((j) => j.name === "signatures");

  it("checks registry signatures (pnpm) and provenance attestations (npm 11 or newer) in a read-only job", () => {
    expect(job, "ci.yml has a signatures job").toBeDefined();
    expect(job!.text).toMatch(/^ {4}permissions:\n {6}contents: read\n/m);
    expect(writeScopes(job!)).toEqual([]);
    expect(job!.text).not.toMatch(/\$\{\{\s*secrets\.|continue-on-error|--ignore-registry-errors/);
    expect(job!.text).toMatch(/node-version: 24\b/);
    expect(job!.text).toMatch(/run: pnpm install --frozen-lockfile --ignore-scripts --config\.node-linker=hoisted$/m);
    expect(job!.text).toMatch(/run: pnpm audit signatures$/m);
    expect(job!.text).toMatch(/^ {10}npm audit signatures$/m);
    expect(job!.text).toMatch(/-lt 11 \]/);
  });
});

describe("workflow shape: release SBOMs", () => {
  const release = jobsOf(readFileSync(resolve(dir, "release.yml"), "utf8"));
  const build = release.find((j) => j.name === "build")!;
  const publish = release.find((j) => j.name === "publish")!;
  const dry = jobsOf(readFileSync(resolve(dir, "ci.yml"), "utf8")).find((j) => j.name === "release-files");
  /** One step, from its "- name:" line up to the next step (or comment, or blank line) or the end of the job. */
  const step = (text: string, name: string) => {
    const at = text.indexOf(`      - name: ${name}\n`);
    if (at < 0) return "";
    const first = text.indexOf("\n", at) + 1;
    const rest = text.slice(first);
    // The step ends at the next step, a comment or blank line at step level or above, or the end of the job.
    const next = rest.search(/^(?: {6}- | {0,6}#|\s*$)/m);
    return (text.slice(at, first) + (next < 0 ? rest : rest.slice(0, next))).trimEnd();
  };
  const PACK = "Pack, SBOMs, and checksums";

  it("writes a CycloneDX and an SPDX SBOM per package, checks them, and lists them in SHA256SUMS", () => {
    const s = step(build.text, PACK);
    expect(s).toMatch(/sbom --sbom-format cyclonedx --prod --split --out "\$PWD\/release\/%s-%v\.cdx\.json"/);
    expect(s).toMatch(/sbom --sbom-format spdx --prod --split --out "\$PWD\/release\/%s-%v\.spdx\.json"/);
    expect(s).toMatch(/sha256sum -- \*\.tgz \*\.cdx\.json \*\.spdx\.json burgee\.rb > SHA256SUMS/);
    expect(s).toMatch(/^ {10}node scripts\/check-sboms\.mjs release$/m);
  });

  it("attests and attaches both SBOM formats", () => {
    expect(publish.text).toMatch(/release\/\*\.cdx\.json\n/);
    expect(publish.text).toMatch(/release\/\*\.spdx\.json\n/);
    for (const m of publish.text.matchAll(/gh release (?:upload|create) "\$TAG" ([^\n]*)/g)) {
      expect(m[1]).toContain("./*.cdx.json ./*.spdx.json");
    }
  });

  it("runs the same pack and SBOM step on every pull request, read-only, with nothing published", () => {
    expect(dry, "ci.yml has a release-files job").toBeDefined();
    expect(step(dry!.text, PACK)).toBe(step(build.text, PACK));
    expect(step(build.text, PACK)).not.toBe("");
    expect(dry!.text).toMatch(/^ {4}permissions:\n {6}contents: read\n/m);
    expect(writeScopes(dry!)).toEqual([]);
    expect(dry!.text).not.toMatch(/attest|gh release|upload-artifact|npm publish|skopeo|docker push|\$\{\{\s*secrets\./);
  });
});
