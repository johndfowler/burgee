// Fails when pnpm-lock.yaml resolves a package version that is affected by a vulnerability in CISA's Known Exploited
// Vulnerabilities (KEV) catalog. This is dependency hygiene for this repository, run in continuous integration (CI);
// it is not something the burgee gate does at run time, and a pass means no locked version matched a KEV entry on the
// day it ran, nothing more.
//
//   node scripts/kev-check.mjs                     fetch the KEV catalog, OSV, and GitHub advisories (CI only)
//   node scripts/kev-check.mjs --fixture <file>    no network: read all three from one JSON file (tests)
//   node scripts/kev-check.mjs --lockfile <path>   check another lockfile (default: pnpm-lock.yaml at the repo root)
//
// Two ways a locked version is matched, and either one fails the check:
//   1. OSV (https://osv.dev): every locked name@version goes to OSV's querybatch API, which applies each advisory's
//      affected version ranges. An advisory whose ID or alias is a KEV CVE, or a GitHub Security Advisory (GHSA) that a
//      KEV entry's notes cite, is a match.
//   2. GitHub advisories: KEV notes often link the project's own GitHub advisory. Each one cited is read from GitHub,
//      and its npm version ranges are checked here. This catches an advisory OSV has not mapped to npm versions yet
//      (CVE-2026-140097 in Vite was one on 2026-12-13).
// Exit codes: 0 no match, 1 a match, 2 the check could not run (a source unreachable or a reply that looks wrong).
// Nothing here is sent anywhere except the package names and versions in the lockfile, to OSV.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatReport, runKevCheck } from "./lib/kev.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KEV_URL = "https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json";
const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
const OSV_VULN = "https://api.osv.dev/v1/vulns/";
const GITHUB_API = "https://api.github.com";
const USER_AGENT = "burgee-kev-check (+https://github.com/johndfowler/burgee)";
const OSV_BATCH_SIZE = 1000; // OSV's documented maximum per querybatch request

function arg(name) {
  const i = process.argv.indexOf(name);
  if (i === -1) return undefined;
  const v = process.argv[i + 1];
  if (!v || v.startsWith("--")) throw new Error(`${name} needs a value`);
  return v;
}

async function getJson(url, { method = "GET", body, headers = {}, allow404 = false } = {}) {
  let last;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        body: body === undefined ? undefined : JSON.stringify(body),
        headers: { "user-agent": USER_AGENT, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 404 && allow404) return null;
      if (res.ok) return await res.json();
      last = new Error(`${method} ${url}: HTTP ${res.status}`);
      if (res.status < 500 && res.status !== 429) break;
    } catch (err) {
      last = new Error(`${method} ${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  throw last;
}

function networkSources() {
  const token = process.env.GITHUB_TOKEN;
  const gh = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  return {
    kev: () => getJson(KEV_URL),
    async osvQuery(packages) {
      const out = [];
      for (let i = 0; i < packages.length; i += OSV_BATCH_SIZE) {
        const chunk = packages.slice(i, i + OSV_BATCH_SIZE);
        const queries = chunk.map((p) => ({ package: { ecosystem: "npm", name: p.name }, version: p.version }));
        const reply = await getJson(OSV_BATCH, { method: "POST", body: { queries } });
        if (!Array.isArray(reply?.results) || reply.results.length !== chunk.length) throw new Error(`OSV querybatch: ${reply?.results?.length} results for ${chunk.length} queries`);
        for (let j = 0; j < chunk.length; j++) {
          const ids = (reply.results[j].vulns ?? []).map((v) => v.id);
          let token = reply.results[j].next_page_token;
          while (token) {
            const more = await getJson(OSV_BATCH, { method: "POST", body: { queries: [{ ...queries[j], page_token: token }] } });
            ids.push(...(more?.results?.[0]?.vulns ?? []).map((v) => v.id));
            token = more?.results?.[0]?.next_page_token;
          }
          out.push([...new Set(ids)]);
        }
      }
      return out;
    },
    osvRecord: (id) => getJson(OSV_VULN + encodeURIComponent(id)),
    async githubAdvisory({ ghsa, repo }) {
      if (repo) {
        const r = await getJson(`${GITHUB_API}/repos/${repo}/security-advisories/${ghsa}`, { headers: gh, allow404: true });
        if (r) return r;
      }
      return getJson(`${GITHUB_API}/advisories/${ghsa}`, { headers: gh, allow404: true });
    },
  };
}

function fixtureSources(path) {
  const f = JSON.parse(readFileSync(path, "utf8"));
  return {
    kev: async () => f.kev,
    osvQuery: async (packages) => packages.map((p) => f.osv?.[`${p.name}@${p.version}`] ?? []),
    async osvRecord(id) {
      if (!f.vulns?.[id]) throw new Error(`fixture: no OSV record for ${id}`);
      return f.vulns[id];
    },
    githubAdvisory: async ({ ghsa }) => f.advisories?.[ghsa] ?? null,
  };
}

try {
  const fixture = arg("--fixture");
  const lockfile = resolve(arg("--lockfile") ?? join(ROOT, "pnpm-lock.yaml"));
  const src = fixture ? fixtureSources(resolve(fixture)) : networkSources();
  const report = await runKevCheck({
    lockText: readFileSync(lockfile, "utf8"),
    kev: await src.kev(),
    minKevEntries: fixture ? 1 : 1000,
    osvQuery: src.osvQuery,
    osvRecord: src.osvRecord,
    githubAdvisory: src.githubAdvisory,
  });
  process.stdout.write(formatReport(report));
  process.exitCode = report.findings.length ? 1 : 0;
} catch (err) {
  process.stderr.write(`KEV lockfile check could not run: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 2;
}
