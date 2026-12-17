/* pnpm drill -- --framework: the script end to end, with the plan-aware dial, so its counts are the real run's. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const drill = (...args: string[]) => spawnSync(process.execPath, ["scripts/drill.mjs", ...args], { cwd: root, encoding: "utf8" });

describe("pnpm drill -- --framework acsc-agentic", { timeout: 30_000 }, () => {
  it("prints the gate test record and exits 0 when every cited case passes", () => {
    const r = drill("--framework", "acsc-agentic");
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("burgee drill --framework acsc-agentic: a gate test record, scored offline (no model, no network)");
    expect(r.stdout).toContain("It is a test record, not a compliance claim, a certification, or an endorsement.");
    expect(r.stdout).toMatch(/Record: 126 practices: covered 17, partial 79, not covered 30\. Cited drill cases passed (\d+)\/\1; drill cases passed (\d+)\/\2\./);
    expect(r.stdout).not.toContain("PROBLEM");
  });
  it("is byte-identical across runs", () => {
    expect(drill("--framework", "acsc-agentic").stdout).toBe(drill("--framework", "acsc-agentic").stdout);
  });
  it("refuses an unknown framework and names the known ones (exit 2)", () => {
    const r = drill("--framework", "nist-ai-rmf");
    expect(r.status).toBe(2);
    expect(r.stderr).toBe('burgee drill: unknown framework "nist-ai-rmf". Known: aarm, acsc-agentic, attack-enterprise, csa-aicm, csa-maestro, csa-redteam\n');
    expect(drill("--framework").status).toBe(2);
  });
  it("refuses --framework with --case, since the record needs every case (exit 2)", () => {
    const r = drill("--framework", "acsc-agentic", "--case", "nemesiis");
    expect(r.status).toBe(2);
  });
  it("leaves the plain scorecard unchanged", () => {
    const r = drill();
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("burgee drill: a regression suite of self-written attack chains, scored offline (no model, no network)");
    expect(r.stdout).not.toContain("--framework");
  });
});

/* A preload that refuses every way out: fetch, TCP, TLS, UDP, DNS, HTTP. If the drill tried the network, it would throw. */
const offline = join(mkdtempSync(join(tmpdir(), "burgee-offline-")), "no-network.mjs");
writeFileSync(offline, `
import net from "node:net"; import tls from "node:tls"; import dgram from "node:dgram"; import dns from "node:dns"; import http from "node:http"; import https from "node:https";
const no = (what) => () => { throw new Error("burgee drill tried the network: " + what); };
globalThis.fetch = no("fetch");
net.connect = net.createConnection = no("net.connect"); net.Socket.prototype.connect = no("net.Socket.connect");
tls.connect = no("tls.connect"); dgram.createSocket = no("dgram"); dns.lookup = no("dns.lookup"); dns.resolve = no("dns.resolve");
http.request = http.get = no("http"); https.request = https.get = no("https");
`);
const offlineRun = (script: string, ...args: string[]) => spawnSync(process.execPath, ["--import", offline, script, ...args], { cwd: root, encoding: "utf8" });

describe("pnpm drill -- --framework attack-enterprise, with the network refused", { timeout: 60_000 }, () => {
  it("prints the record from the vendored ATT&CK list and exits 0", () => {
    const r = offlineRun("scripts/drill.mjs", "--framework", "attack-enterprise");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe("burgee drill --framework attack-enterprise: a gate test record, scored offline (no model, no network)");
    expect(r.stdout).toContain("This is burgee's own mapping of ATT&CK to burgee's drills, written by burgee's author. MITRE has not reviewed or endorsed it.");
    expect(r.stdout).toContain("Never fetched at run time.");
    expect(r.stdout).toMatch(/Record: 706 entries: covered 164, partial 400, not covered 12, not command-observable 130\. Cited drill cases passed (\d+)\/\1; drill cases passed (\d+)\/\2\./);
    expect(r.stdout).toMatch(/\nPressure points: 330 entries /);
    expect(r.stdout).not.toContain("PROBLEM");
  });
  it("is byte-identical across runs", () => {
    expect(offlineRun("scripts/drill.mjs", "--framework", "attack-enterprise").stdout).toBe(offlineRun("scripts/drill.mjs", "--framework", "attack-enterprise").stdout);
  });
  it("its generated drills and map are up to date (scripts/attack-map.mjs --check, offline too)", () => {
    const r = offlineRun("scripts/attack-map.mjs", "--check");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
  it("--case reaches the ATT&CK drills", () => {
    const r = offlineRun("scripts/drill.mjs", "--case", "attack-t1003-008");
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("attack-t1003-008: ATT&CK T1003.008 OS Credential Dumping: /etc/passwd and /etc/shadow");
  });
  it("the maintainer update step never opens the network: without a downloaded bundle it stops and says where to get it", () => {
    const r = offlineRun("scripts/attack-update.mjs");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("give --file <bundle>");
    expect(r.stderr).toContain("https://raw.githubusercontent.com/mitre-attack/attack-stix-data/a8db2f52eb933c9c99060c123e088b3326d3a607/enterprise-attack/enterprise-attack-20.1.json");
  });
  it("the preload really refuses the network", () => {
    const r = spawnSync(process.execPath, ["--import", offline, "-e", "fetch('https://example.com').catch(()=>{})"], { encoding: "utf8" });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("burgee drill tried the network: fetch");
  });
});

/* The two CSA maps: same script, same offline rule. Their counts are pinned in packages/core/test/fixtures/csa-frameworks.json. */
const csa = JSON.parse(readFileSync(resolve(root, "packages/core/test/fixtures/csa-frameworks.json"), "utf8")) as { maps: Array<{ id: string; counts: { total: number; covered: number; partial: number; not_covered: number } }> };
describe.each(csa.maps)("pnpm drill -- --framework $id, with the network refused", { timeout: 30_000 }, ({ id, counts }) => {
  it("prints the record, says CSA has not reviewed it, and exits 0", () => {
    const r = offlineRun("scripts/drill.mjs", "--framework", id);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.split("\n")[0]).toBe(`burgee drill --framework ${id}: a gate test record, scored offline (no model, no network)`);
    expect(r.stdout).toContain("The Cloud Security Alliance (CSA) has not reviewed or endorsed it, and burgee has no affiliation with CSA.");
    expect(r.stdout).toMatch(new RegExp(`Record: ${counts.total} entries: covered ${counts.covered}, partial ${counts.partial}, not covered ${counts.not_covered}\\. Cited drill cases passed (\\d+)/\\1; drill cases passed (\\d+)/\\2\\.`));
    expect(r.stdout).not.toContain("PROBLEM");
  });
  it("is byte-identical across runs", () => {
    expect(offlineRun("scripts/drill.mjs", "--framework", id).stdout).toBe(offlineRun("scripts/drill.mjs", "--framework", id).stdout);
  });
});
