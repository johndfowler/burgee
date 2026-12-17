/* burgee hook <harness> --install --preset team: the preset output is golden, the merge only tightens, and an
   existing settings file is never loosened. Offline: no model, no network; files go to a temporary folder. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backupPath, installMain, loosenedBy, managedSettingsPath, mergeTighten, STRICT, teamPresetClaude, teamPresetCodexToml } from "../src/hook-install.js";
import { hookMain } from "../src/hook.js";

const root = resolve(import.meta.dirname, "../../..");
const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, "fixtures/team-preset", name), "utf8");
const NOW = new Date("2026-12-17T21:00:00Z");
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "burgee-install-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const run = (harness: string, argv: string[], cwd: string) => {
  let out = "", err = "";
  const code = installMain(harness, argv, { out: (s) => { out += s; }, err: (s) => { err += s; } }, { cwd, now: NOW, platform: "linux" });
  return { code, out, err };
};
type Obj = Record<string, unknown>;

/* Every key path the Claude Code preset writes, with the page of Anthropic's docs that documents it. A key that is
   not here fails the test: add it only after checking the docs. */
const DOCUMENTED: Record<string, string> = {
  "permissions.disableBypassPermissionsMode": "https://code.claude.com/docs/en/settings-reference#permissions-disablebypasspermissionsmode",
  "permissions.deny": "https://code.claude.com/docs/en/settings-reference#permissions-deny",
  "disableAutoMode": "https://code.claude.com/docs/en/settings-reference#disableautomode",
  "allowManagedHooksOnly": "https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly",
  "hooks.PreToolUse": "https://code.claude.com/docs/en/hooks",
  "sandbox.enabled": "https://code.claude.com/docs/en/settings-reference#sandbox-enabled",
  "sandbox.allowUnsandboxedCommands": "https://code.claude.com/docs/en/settings-reference#sandbox-allowunsandboxedcommands",
  "sandbox.network.allowedDomains": "https://code.claude.com/docs/en/settings-reference#sandbox-network-alloweddomains",
};
const leafPaths = (o: Obj, prefix = ""): string[] => Object.entries(o).flatMap(([k, v]) => {
  const p = prefix ? `${prefix}.${k}` : k;
  return v && typeof v === "object" && !Array.isArray(v) && p !== "hooks.PreToolUse" ? leafPaths(v as Obj, p) : [p];
});

describe("team preset: golden output", () => {
  it("the Claude Code managed preset is the committed file", () => {
    expect(JSON.stringify(teamPresetClaude("managed"), null, 2) + "\n").toBe(fixture("claude-managed.json"));
  });
  it("the Claude Code project preset is the committed file, without the managed-only key", () => {
    const p = teamPresetClaude("project");
    expect(JSON.stringify(p, null, 2) + "\n").toBe(fixture("claude-project.json"));
    expect("allowManagedHooksOnly" in p).toBe(false);
  });
  it("the Codex requirements.toml block is the committed file", () => {
    expect(teamPresetCodexToml()).toBe(fixture("codex-requirements.toml"));
  });
  it("every key the preset writes is documented, and docs/team-setup.md cites each one", () => {
    const doc = readFileSync(resolve(root, "docs/team-setup.md"), "utf8");
    for (const p of leafPaths(teamPresetClaude("managed"))) {
      expect(DOCUMENTED[p], `${p} has no docs entry`).toBeDefined();
      expect(doc, p).toContain(`\`${p}\``);
      expect(doc, DOCUMENTED[p]).toContain(DOCUMENTED[p]!);
    }
    for (const p of Object.keys(STRICT)) expect(DOCUMENTED[p], p).toBeDefined();
  });
  it("the preset names no host, company, or tenant: the allowlist starts empty", () => {
    const m = teamPresetClaude("managed") as { sandbox: { network: { allowedDomains: unknown[] } } };
    expect(m.sandbox.network.allowedDomains).toEqual([]);
    expect(JSON.stringify(m)).not.toMatch(/https?:|\.com\b|\.org\b|\.io\b/);
  });
  it("the managed path is the one the managed-settings page names for each system", () => {
    expect(managedSettingsPath("darwin")).toBe("/Library/Application Support/ClaudeCode/managed-settings.json");
    expect(managedSettingsPath("linux")).toBe("/etc/claude-code/managed-settings.json");
    expect(managedSettingsPath("win32")).toBe("C:\\Program Files\\ClaudeCode\\managed-settings.json");
  });
});

describe("team preset: the merge only tightens", () => {
  const looser: Obj = {
    model: "some-model",
    disableAllHooks: true,
    permissions: { allow: ["Bash(npm run *)"], ask: ["Bash(git push *)"], deny: ["Read(./secrets/**)", "Bash(curl *)"], defaultMode: "bypassPermissions" },
    hooks: {
      PreToolUse: [
        { matcher: "WebFetch", hooks: [{ type: "command", command: "/opt/hooks/fetch-check", timeout: 10 }] },
        { matcher: "*", hooks: [{ type: "command", command: "/usr/local/bin/burgee", args: ["hook", "claude"], timeout: 30 }] },
      ],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "logger" }] }],
    },
    sandbox: { enabled: false, allowUnsandboxedCommands: true, excludedCommands: ["docker *"], network: { allowedDomains: ["registry.example"] } },
    allowManagedHooksOnly: false,
  };

  it("keeps every existing entry and value, moves only the known switches to their strict value", () => {
    const { merged, changes, notes } = mergeTighten(looser, teamPresetClaude("managed"));
    expect(loosenedBy(looser, merged)).toEqual([]);
    const m = merged as { permissions: Obj; sandbox: Obj & { network: Obj }; hooks: { PreToolUse: Obj[]; PostToolUse: unknown } } & Obj;
    expect(m.model).toBe("some-model");
    expect(m.permissions.allow).toEqual(["Bash(npm run *)"]);
    expect(m.permissions.ask).toEqual(["Bash(git push *)"]);
    expect(m.permissions.defaultMode).toBe("bypassPermissions");
    expect((m.permissions.deny as string[]).slice(0, 2)).toEqual(["Read(./secrets/**)", "Bash(curl *)"]);
    expect((m.permissions.deny as string[]).filter((r) => r === "Bash(curl *)")).toHaveLength(1);
    expect(m.sandbox.enabled).toBe(true);
    expect(m.sandbox.allowUnsandboxedCommands).toBe(false);
    expect(m.sandbox.excludedCommands).toEqual(["docker *"]);
    expect(m.sandbox.network.allowedDomains).toEqual(["registry.example"]);
    expect(m.allowManagedHooksOnly).toBe(true);
    expect(m.disableAllHooks).toBe(true);
    expect(m.hooks.PostToolUse).toEqual(looser.hooks && (looser.hooks as Obj).PostToolUse);
    // The burgee hook already there gains onFailure "block"; no second burgee hook is added.
    expect(m.hooks.PreToolUse).toHaveLength(2);
    expect((m.hooks.PreToolUse[1]!.hooks as Obj[])[0]!.onFailure).toBe("block");
    expect(changes.some((c) => c.path === "hooks.PreToolUse[burgee].onFailure")).toBe(true);
    expect(notes.join("\n")).toMatch(/disableAllHooks is true/);
    expect(notes.join("\n")).toMatch(/defaultMode is "bypassPermissions"/);
  });

  it("running it twice changes nothing the second time", () => {
    const once = mergeTighten(looser, teamPresetClaude("managed")).merged;
    const twice = mergeTighten(once, teamPresetClaude("managed"));
    expect(twice.changes).toEqual([]);
    expect(twice.merged).toEqual(once);
  });

  it("a stricter file stays as strict, and a value of another shape is left alone with a note", () => {
    const strict: Obj = { sandbox: { enabled: true, allowUnsandboxedCommands: false, network: { allowedDomains: [], allowManagedDomainsOnly: true } }, permissions: { deny: ["*"] } };
    const { merged } = mergeTighten(strict, teamPresetClaude("managed"));
    expect(loosenedBy(strict, merged)).toEqual([]);
    expect((merged.sandbox as Obj & { network: Obj }).network.allowManagedDomainsOnly).toBe(true);
    const odd: Obj = { permissions: { deny: "Bash(curl *)" } };
    const r = mergeTighten(odd, teamPresetClaude("managed"));
    expect((r.merged.permissions as Obj).deny).toBe("Bash(curl *)");
    expect(r.notes.join("\n")).toMatch(/permissions\.deny is/);
  });

  it("never loosens any of a few hundred generated settings files", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const pick = <T>(xs: readonly T[]) => xs[rnd(xs.length)]!;
    const values = [true, false, "disable", "enable", 0, 3, null, [], ["Bash(curl *)"], ["x"], {}, { a: 1 }];
    const keys = ["permissions", "deny", "allow", "disableBypassPermissionsMode", "disableAutoMode", "allowManagedHooksOnly", "sandbox", "enabled", "allowUnsandboxedCommands", "network", "allowedDomains", "hooks", "PreToolUse", "other"];
    const gen = (depth: number): Obj => {
      const o: Obj = {};
      for (let i = rnd(5); i > 0; i--) o[pick(keys)] = depth > 0 && rnd(3) === 0 ? gen(depth - 1) : structuredClone(pick(values));
      return o;
    };
    for (let i = 0; i < 400; i++) {
      const before = gen(3);
      const snapshot = structuredClone(before);
      for (const scope of ["managed", "project"] as const) {
        const { merged } = mergeTighten(before, teamPresetClaude(scope));
        expect(loosenedBy(before, merged), JSON.stringify(before)).toEqual([]);
        expect(mergeTighten(merged, teamPresetClaude(scope)).changes, JSON.stringify(before)).toEqual([]);
      }
      expect(before).toEqual(snapshot); // the input object is not changed
    }
  });

  it("loosenedBy names a removed entry, a removed key, and a changed value", () => {
    expect(loosenedBy({ permissions: { deny: ["a", "b"] } }, { permissions: { deny: ["a"] } })).toEqual(['permissions.deny lost "b"']);
    expect(loosenedBy({ sandbox: { enabled: true } }, { sandbox: {} })).toEqual(["sandbox.enabled was removed"]);
    expect(loosenedBy({ sandbox: { enabled: true } }, { sandbox: { enabled: false } })).toEqual(["sandbox.enabled changed from true to false"]);
    expect(loosenedBy({ model: "a" }, { model: "b" })).toHaveLength(1);
  });
});

describe("team preset: the command", () => {
  it("writes the managed preset into a new file, then has nothing to do on a second run", () => {
    const d = tmp();
    const r = run("claude", ["--install", "--preset", "team", "--file", "managed-settings.json"], d);
    expect(r.code).toBe(0);
    expect(readFileSync(join(d, "managed-settings.json"), "utf8")).toBe(fixture("claude-managed.json"));
    expect(r.out).toMatch(/8 changes; nothing loosened/);
    expect(readdirSync(d)).toEqual(["managed-settings.json"]); // no backup of a file that did not exist
    const again = run("claude", ["--install", "--preset", "team", "--file", "managed-settings.json"], d);
    expect(again.code).toBe(0);
    expect(again.out).toMatch(/already holds the team preset; nothing written/);
  });

  it("backs up an existing file before it writes, and never over an earlier backup", () => {
    const d = tmp();
    const file = join(d, "managed-settings.json");
    const old = JSON.stringify({ permissions: { allow: ["Bash(ls *)"] } }, null, 2) + "\n";
    writeFileSync(file, old);
    writeFileSync(join(d, "managed-settings.2026-12-17.bak.json"), "earlier backup");
    const r = run("claude", ["--install", "--preset", "team", "--file", file], d);
    expect(r.code).toBe(0);
    expect(readFileSync(join(d, "managed-settings.2026-12-17-2.bak.json"), "utf8")).toBe(old);
    expect(readFileSync(join(d, "managed-settings.2026-12-17.bak.json"), "utf8")).toBe("earlier backup");
    const now = JSON.parse(readFileSync(file, "utf8")) as { permissions: Obj };
    expect(now.permissions.allow).toEqual(["Bash(ls *)"]);
    expect(backupPath(file, NOW)).toBe(join(d, "managed-settings.2026-12-17-3.bak.json"));
  });

  it("--project writes <dir>/.claude/settings.json without the managed-only key and says so", () => {
    const d = tmp();
    mkdirSync(join(d, "app"));
    const r = run("claude", ["--install", "--preset", "team", "--project", "app"], d);
    expect(r.code).toBe(0);
    expect(readFileSync(join(d, "app", ".claude", "settings.json"), "utf8")).toBe(fixture("claude-project.json"));
    expect(r.out).toMatch(/allowManagedHooksOnly is a managed-only key/);
  });

  it("--dry-run shows the changes and writes nothing", () => {
    const d = tmp();
    const r = run("claude", ["--install", "--preset", "team", "--project", "--dry-run"], d);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/\+ sandbox\.enabled {2}true/);
    expect(r.out).toMatch(/dry run, nothing written/);
    expect(existsSync(join(d, ".claude"))).toBe(false);
  });

  it("refuses a file it cannot read as a JSON object and leaves it byte for byte", () => {
    for (const body of ["{ not json", "[1, 2]", "// comment\n{}"]) {
      const d = tmp();
      const file = join(d, "settings.json");
      writeFileSync(file, body);
      const r = run("claude", ["--install", "--preset", "team", "--file", file], d);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/nothing written/);
      expect(readFileSync(file, "utf8")).toBe(body);
      expect(readdirSync(d)).toEqual(["settings.json"]);
    }
  });

  it("asks for --preset team and exactly one target", () => {
    const d = tmp();
    expect(run("claude", ["--install", "--project"], d).err).toMatch(/needs --preset team/);
    expect(run("claude", ["--install", "--preset", "strict", "--project"], d).code).toBe(1);
    expect(run("claude", ["--install", "--preset", "team"], d).err).toMatch(/say where to write/);
    expect(run("claude", ["--install", "--preset", "team", "--managed", "--project"], d).err).toMatch(/choose one of/);
    expect(run("claude", ["--install", "--preset", "team", "--project", "--bogus"], d).err).toMatch(/unknown option --bogus/);
  });

  it("--hook-command sets the hook program (an absolute path for managed settings)", () => {
    const d = tmp();
    run("claude", ["--install", "--preset", "team", "--file", "m.json", "--hook-command", "/opt/burgee/bin/burgee"], d);
    const m = JSON.parse(readFileSync(join(d, "m.json"), "utf8")) as { hooks: { PreToolUse: { hooks: Obj[] }[] } };
    expect(m.hooks.PreToolUse[0]!.hooks[0]!.command).toBe("/opt/burgee/bin/burgee");
  });

  it("Codex: prints the requirements.toml block and writes nothing; a target is refused", () => {
    const d = tmp();
    const r = run("codex", ["--install", "--preset", "team"], d);
    expect(r.code).toBe(0);
    expect(r.out).toBe(fixture("codex-requirements.toml"));
    expect(r.err).toMatch(/writes nothing for Codex/);
    expect(readdirSync(d)).toEqual([]);
    expect(run("codex", ["--install", "--preset", "team", "--project"], d).code).toBe(1);
  });

  it("reaches the installer through burgee hook, without reading stdin", async () => {
    const d = tmp();
    let out = "";
    const never: AsyncIterable<string> = { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) };
    const code = await hookMain(["codex", "--install", "--preset", "team"], { out: (s) => { out += s; }, err: () => {} }, never);
    expect(code).toBe(0);
    expect(out).toBe(fixture("codex-requirements.toml"));
    expect(readdirSync(d)).toEqual([]);
  });
});
