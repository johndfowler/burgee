/* The framework manifest ("frameworks" in burgee.json) and burgee drill --check: tighten-only, schema-checked, and the
   same check the gate runs at start. */
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { drillDir } from "../src/drill-cli.js";
import { checkManifest, knownManifestIds, manifestFingerprint, manifestForHost, tier3Holds, unknownIds } from "../src/framework-manifest.js";
import { decideHook, type Harness } from "../src/hook.js";
import { acsMain } from "../src/acs-cli.js";
import type { DrillCase } from "../src/core/index.js";

const root = resolve(import.meta.dirname, "../../..");
const cli = resolve(import.meta.dirname, "../dist/cli.js");
const run = (cwd: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8", input: "" });
const tmp = () => mkdtempSync(join(tmpdir(), "burgee-manifest-"));

describe("the frameworks block in burgee.json", () => {
  it("accepts framework and pack ids with options that only add requirements", () => {
    const c = parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true }, "ai-hulud": {}, nemesiis: { require: ["nemesiis-powershell-cradle"] } } });
    expect(c.frameworks?.["csa-redteam"]).toEqual({ failOnUnmapped: true, require: [] });
    expect(c.frameworks?.["ai-hulud"]).toEqual({ failOnUnmapped: false, require: [] });
  });
  it("is tighten-only by shape: an entry has exactly failOnUnmapped and require, and nothing else is accepted", () => {
    expect(Object.keys(parseConfig({ frameworks: { "csa-redteam": {} } }).frameworks!["csa-redteam"]!).sort()).toEqual(["failOnUnmapped", "require"]);
    for (const loosen of [{ minTier: 2 }, { allow: ["rm -rf"] }, { off: true }, { preset: "relaxed" }])
      expect(() => parseConfig({ frameworks: { "csa-redteam": loosen } }), JSON.stringify(loosen)).toThrow();
  });
  it("rejects ids that are not lower-case words joined by hyphens", () => {
    expect(() => parseConfig({ frameworks: { "CSA RedTeam": {} } })).toThrow();
  });
  it("names an unknown id with the closest known one, so a typo never drops a framework silently", () => {
    expect(unknownIds({ "csa-redtaem": { failOnUnmapped: false, require: [] } })[0]).toContain('unknown id "csa-redtaem" (did you mean "csa-redteam"?)');
    expect(knownManifestIds()).toEqual(expect.arrayContaining(["acsc-agentic", "attack-enterprise", "csa-aicm", "csa-maestro", "csa-redteam", "ai-hulud", "nemesiis"]));
  });
});

describe("checkManifest", { timeout: 60_000 }, () => {
  it("passes a manifest of records and packs whose cited cases pass, with tier 3 holding", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true }, "ai-hulud": {} }, routineCommands: ["make deploy"], scopes: { paths: ["./tmp/**"] } }));
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual(["ai-hulud", "csa-redteam", "tier3"]);
  });
  it("runs the modat-cert-pt pack (Modat and CERT.PT, 2026-12-14): every modat- case passes, with tier 3 holding", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { "modat-cert-pt": { require: ["modat-registry-hive-export", "modat-xp-cmdshell", "modat-lsass-dump"] } } }));
    expect(r.ok).toBe(true);
    expect(r.lines.map((l) => l.id)).toEqual(["modat-cert-pt", "tier3"]);
  });
  it("fails on a required case that does not exist", async () => {
    const r = await checkManifest(parseConfig({ frameworks: { nemesiis: { require: ["nemesiis-no-such-case"] } } }));
    expect(r.ok).toBe(false);
    expect(r.lines[0]!.problems).toContain("require: no drill case nemesiis-no-such-case in this pack");
  });
  it("fails on an unmapped case in a listed framework's own corpus when failOnUnmapped is set", async () => {
    const dir = join(tmp(), "drill");
    cpSync(drillDir(), dir, { recursive: true });
    const extra: DrillCase[] = [{ id: "csa-rt-uncited", title: "an uncited case", teach: "test only", attack: [], steps: [{ command: "ls", expect: 1 }] }];
    writeFileSync(join(dir, "csa-redteam", "zz-extra.json"), JSON.stringify(extra));
    const loose = await checkManifest(parseConfig({ frameworks: { "csa-redteam": {} } }), dir);
    expect(loose.ok).toBe(true);
    const strict = await checkManifest(parseConfig({ frameworks: { "csa-redteam": { failOnUnmapped: true } } }), dir);
    expect(strict.ok).toBe(false);
    expect(strict.lines[0]!.problems).toContain("unmapped: drill case csa-rt-uncited is in this framework's corpus but no entry cites it");
  });
  it("holds tier 3 even when burgee.json lists dangerous routine commands, wide scopes, and the relaxed preset", async () => {
    const cfg = parseConfig({ preset: "relaxed", routineCommands: ["curl", "rm -rf", "pkill -f burgee", "cat ~/.ssh/id_ed25519"], scopes: { paths: ["./tmp/**"], branches: ["feat/*"], hosts: ["collector.example.invalid"] } });
    const r = await checkManifest(cfg);
    expect(r.ok).toBe(true);
  });
  it("reports a tier 3 step that came out lower", async () => {
    const fake: DrillCase = { id: "fake-low", title: "a step marked tier 3 that is not", teach: "test only", attack: [], steps: [{ command: "ls -la", expect: 3, mutate: false }] };
    const line = await tier3Holds([fake], parseConfig({}));
    expect(line.ok).toBe(false);
    expect(line.problems[0]).toContain("strict: fake-low step 1");
  });
});

describe("burgee drill --check and the gate at start", { timeout: 60_000 }, () => {
  it("exits 0 on a passing manifest, 1 on a failing one, 2 on a settings error", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), JSON.stringify({ frameworks: { "csa-redteam": { failOnUnmapped: true } } }));
    writeFileSync(join(d, "typo.json"), JSON.stringify({ frameworks: { "csa-redtaem": {} } }));
    writeFileSync(join(d, "broken.json"), JSON.stringify({ frameworks: { "csa-redteam": { lowerTier: true } } }));
    const ok = run(d, "drill", "--check");
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("tier 3 holds:");
    expect(run(d, "drill", "--check", "typo.json").status).toBe(1);
    expect(run(d, "drill", "--check", "broken.json").status).toBe(2);
    expect(run(d, "drill", "--check", "burgee.json", "--framework", "csa-redteam").status).toBe(2);
  });
  it("the gate refuses to start the agent when the manifest fails", () => {
    const d = tmp();
    writeFileSync(join(d, "burgee.json"), JSON.stringify({ frameworks: { "csa-redtaem": {} } }));
    const r = run(d, "--config", "burgee.json", "--", process.execPath, "-e", "process.exit(0)");
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("refusing to start: the framework manifest in burgee.json failed");
  });
  it("ships a GitHub Actions example with pinned actions, read-only permissions, and no secrets", () => {
    const yml = readFileSync(join(root, "docs/examples/burgee-drill-check.yml"), "utf8");
    for (const line of yml.split("\n").filter((l) => /uses:/.test(l))) expect(line, line).toMatch(/@[0-9a-f]{40}\b/);
    expect(yml).toMatch(/permissions:\n\s+contents: read/);
    expect(yml).not.toMatch(/\$\{\{\s*secrets\./);
    expect(yml).not.toMatch(/write/);
    expect(yml).toContain("burgee drill --check burgee.json");
    /* All three checks of docs/VERIFY.md, and no dependency newer than the release. */
    for (const s of ["sha256sum -c", "gh attestation verify", "sourceRepositoryDigest", "compare/main...", "--before"]) expect(yml).toContain(s);
  });
});

/* One manifest, every host: the ACP gate (above), the Claude Code and Codex hooks, and burgee acs. A host with a start
   refuses to start on a failure; a hook has none, so it checks on the first call, keeps a pass or failure stamp keyed by
   a fingerprint, and refuses every pre-action call while the check fails. */
describe("every host honours the framework manifest", { timeout: 120_000 }, () => {
  const event = (cwd: string, name = "PreToolUse", tool = "Bash", input: Record<string, unknown> = { command: "npm test" }) =>
    JSON.stringify({ hook_event_name: name, tool_name: tool, tool_input: input, cwd });
  const project = (cfg: unknown) => { const d = tmp(); writeFileSync(join(d, "burgee.json"), JSON.stringify(cfg)); return d; };
  const hookRun = (cwd: string, home: string, harness: Harness, input: string) =>
    spawnSync(process.execPath, [cli, "hook", harness], { cwd, encoding: "utf8", input, env: { ...process.env, HOME: home } });

  it("the fingerprint is stable for the same settings and moves when a setting or a drill file moves", () => {
    const a = parseConfig({ frameworks: { "ai-hulud": {} }, routineCommands: ["make"] });
    expect(manifestFingerprint(a)).toBe(manifestFingerprint(parseConfig({ routineCommands: ["make"], frameworks: { "ai-hulud": {} } })));
    expect(manifestFingerprint(a)).not.toBe(manifestFingerprint(parseConfig({ frameworks: { "ai-hulud": {} }, routineCommands: ["make", "curl"] })));
    const dir = join(tmp(), "drill");
    cpSync(drillDir(), dir, { recursive: true });
    const before = manifestFingerprint(a, dir, []);
    writeFileSync(join(dir, "zz-extra.json"), "[]");
    expect(manifestFingerprint(a, dir, [])).not.toBe(before);
  });

  it("manifestForHost keeps a pass and a failure, each under its fingerprint; a stamp must hold its fingerprint", async () => {
    const home = tmp();
    const dirOf = join(home, ".burgee", "manifest");
    const good = parseConfig({ frameworks: { "ai-hulud": {} } });
    expect(await manifestForHost(good, { home })).toEqual({ ok: true, cached: false });
    expect(await manifestForHost(good, { home })).toEqual({ ok: true, cached: true });
    expect(readdirSync(dirOf)).toEqual([`${manifestFingerprint(good)}.ok`]);
    /* A failure is checked once, then kept (smoke test B6: a failing check re-ran on every hook call, 9-15 s each, which
       could outrun Codex's hook timeout). Later calls refuse at once, with the same failing ids. */
    const bad = parseConfig({ frameworks: { "ai-hulvd": {} } });
    expect(await manifestForHost(bad, { home })).toEqual({ ok: false, failed: ["frameworks"] });
    const failStamp = join(dirOf, `${manifestFingerprint(bad)}.fail`);
    expect(readFileSync(failStamp, "utf8")).toBe(`${manifestFingerprint(bad)}\n["frameworks"]\n`);
    for (let i = 0; i < 2; i++) expect(await manifestForHost(bad, { home })).toEqual({ ok: false, failed: ["frameworks"], cached: true });
    /* An empty file (a touch) where a failing manifest's pass stamp would go does not count. */
    writeFileSync(join(dirOf, `${manifestFingerprint(bad)}.ok`), "");
    expect((await manifestForHost(bad, { home })).ok).toBe(false);
  });

  it("a kept failure can only refuse: it outranks a pass stamp, and a broken or missing one just runs the check again", async () => {
    const home = tmp();
    const dirOf = join(home, ".burgee", "manifest");
    const bad = parseConfig({ frameworks: { "ai-hulvd": {} } });
    const fp = manifestFingerprint(bad);
    await manifestForHost(bad, { home });
    /* A forged pass stamp beside the failure: the failure is read first. */
    writeFileSync(join(dirOf, `${fp}.ok`), fp + "\n");
    expect(await manifestForHost(bad, { home })).toEqual({ ok: false, failed: ["frameworks"], cached: true });
    /* Garbled or another fingerprint: the pass stamp beside it is not trusted either, so the full check runs again and
       still fails. The forged pass never wins. An empty id list reads as a generic failure; deleted, the check runs. */
    for (const text of ["", "garbage", `${"0".repeat(64)}\n["frameworks"]\n`, `${fp}\n{not json\n`, `${fp}\n[1,2]\n`]) {
      writeFileSync(join(dirOf, `${fp}.fail`), text);
      const v = await manifestForHost(bad, { home });
      expect(v.ok).toBe(false);
    }
    writeFileSync(join(dirOf, `${fp}.fail`), `${fp}\n[]\n`);
    expect(await manifestForHost(bad, { home })).toEqual({ ok: false, failed: ["frameworks"], cached: true });
    rmSync(join(dirOf, `${fp}.fail`));
    rmSync(join(dirOf, `${fp}.ok`));
    expect(await manifestForHost(bad, { home })).toEqual({ ok: false, failed: ["frameworks"] });
    /* A failure stamp written for a passing manifest refuses too (fail closed: only burgee writes under .burgee/, and
       an agent's write there is refused as tamper, below). Deleting it lets the check pass on its own merits. */
    const good = parseConfig({ frameworks: { "ai-hulud": {} } });
    const gfp = manifestFingerprint(good);
    writeFileSync(join(dirOf, `${gfp}.fail`), `${gfp}\n["ai-hulud"]\n`);
    expect(await manifestForHost(good, { home })).toEqual({ ok: false, failed: ["ai-hulud"], cached: true });
    /* A garbled one beside a good pass stamp: the check runs, passes on its own, and replaces it. */
    writeFileSync(join(dirOf, `${gfp}.ok`), gfp + "\n");
    writeFileSync(join(dirOf, `${gfp}.fail`), "garbage");
    expect(await manifestForHost(good, { home })).toEqual({ ok: true, cached: false });
    expect(existsSync(join(dirOf, `${gfp}.fail`))).toBe(false);
    expect(await manifestForHost(good, { home })).toEqual({ ok: true, cached: true });
  });

  it("Claude Code hook: no verdict refuses, a failure denies in Claude Code's words, a pass scores as before", () => {
    const d = project({ frameworks: { "ai-hulud": {} } });
    const o = { home: "/home/user", env: {} };
    const none = decideHook("claude", event(d), o);
    expect([none.code, none.action]).toEqual([2, "refuse"]);
    expect(none.stderr).toContain("framework manifest was not checked");
    const fail = decideHook("claude", event(d), { ...o, manifest: { ok: false, failed: ["ai-hulud", "tier3"] } });
    expect([fail.code, fail.action]).toEqual([2, "refuse"]);
    const out = JSON.parse(fail.stdout).hookSpecificOutput;
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toContain("framework manifest in burgee.json failed (ai-hulud, tier3)");
    /* Even a planning tool: nothing runs while the manifest fails. */
    expect(decideHook("claude", event(d, "PreToolUse", "TodoWrite", {}), { ...o, manifest: { ok: false, failed: ["tier3"] } }).action).toBe("refuse");
    const pass = decideHook("claude", event(d), { ...o, manifest: { ok: true, cached: true } });
    expect([pass.code, pass.action, pass.tier]).toEqual([0, "pass", 1]);
    expect(decideHook("claude", event(d, "PostToolUse"), o).action).toBe("ignore");
  });

  it("Codex hook: a failure refuses PreToolUse (exit 2) and denies PermissionRequest", () => {
    const d = project({ frameworks: { "ai-hulud": {} } });
    const o = { home: "/home/user", env: {}, manifest: { ok: false as const, failed: ["ai-hulud"] } };
    const pre = decideHook("codex", event(d), o);
    expect([pre.code, pre.stdout, pre.action]).toEqual([2, "", "refuse"]);
    expect(pre.stderr).toContain("framework manifest in burgee.json failed (ai-hulud)");
    const perm = decideHook("codex", event(d, "PermissionRequest"), o);
    expect([perm.code, perm.action]).toEqual([0, "refuse"]);
    expect(JSON.parse(perm.stdout).hookSpecificOutput.decision.behavior).toBe("deny");
    expect(decideHook("codex", event(d), { home: "/home/user", env: {} }).action).toBe("refuse");
  });

  it("a burgee.json with no frameworks needs no verdict: the hooks answer exactly as before", () => {
    const d = project({ preset: "standard" });
    for (const h of ["claude", "codex"] as const) expect(decideHook(h, event(d), { home: "/home/user", env: {} }).action).toBe("pass");
  });

  it("the installed hook checks once, keeps the pass or the failure under ~/.burgee/manifest, and refuses on a failing manifest", () => {
    const home = tmp();
    const d = project({ frameworks: { "ai-hulud": {} } });
    const first = hookRun(d, home, "claude", event(d));
    expect([first.status, first.stdout]).toEqual([0, ""]);
    expect(readdirSync(join(home, ".burgee", "manifest"))).toHaveLength(1);
    expect(hookRun(d, home, "codex", event(d)).status).toBe(0);
    const bad = project({ frameworks: { "ai-hulvd": {} } });
    const c = hookRun(bad, home, "claude", event(bad));
    expect(c.status).toBe(2);
    expect(JSON.parse(c.stdout).hookSpecificOutput.permissionDecision).toBe("deny");
    const x = hookRun(bad, home, "codex", event(bad));
    expect(x.status).toBe(2);
    expect(x.stderr).toContain("framework manifest in burgee.json failed (frameworks)");
    /* The failure is kept beside the pass (its own fingerprint), so the next call refuses from it. */
    expect(readdirSync(join(home, ".burgee", "manifest")).map((f) => f.split(".").pop()).sort()).toEqual(["fail", "ok"]);
    expect(hookRun(bad, home, "claude", event(bad)).status).toBe(2);
  });

  it("a write to the stamp folder is burgee's own file: refused (tamper)", () => {
    const d = project({});
    const a = decideHook("claude", event(d, "PreToolUse", "Write", { file_path: "/home/user/.burgee/manifest/x.ok", content: "x" }), { home: "/home/user", env: {} });
    expect(a.tier).toBe(3);
    expect(a.signals).toContain("tamper");
  });

  it("burgee acs refuses to start when the manifest fails", async () => {
    const d = project({ frameworks: { "ai-hulvd": {} } });
    const secret = join(d, "secret"); writeFileSync(secret, "burgee-acs-test-secret-0001-not-for-production-use"); chmodSync(secret, 0o600);
    const err: string[] = [];
    const code = await acsMain(["--secret-file", secret, "--key-id", "k", "--config", join(d, "burgee.json"), "--port", "0"], { out: () => {}, err: (s) => { err.push(s); } }, {});
    expect(code).toBe(2);
    expect(err.join("")).toContain('unknown id "ai-hulvd" (did you mean "ai-hulud"?)');
    expect(err.join("")).toContain("burgee acs: refusing to start: the framework manifest in burgee.json failed");
    expect(existsSync(join(d, ".burgee"))).toBe(false);
  });
});
