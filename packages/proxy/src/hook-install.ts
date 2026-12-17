/* burgee hook <harness> --install --preset team: one command that pairs the harness's own permission settings with
   burgee as its pre-action hook, so a team starts with both on day one.

     burgee hook claude --install --preset team --managed           the system managed-settings.json (needs admin rights)
     burgee hook claude --install --preset team --project [dir]     <dir>/.claude/settings.json (default: this folder)
     burgee hook claude --install --preset team --file <path>       the managed preset, written to a file you choose
     burgee hook codex  --install --preset team                     prints a requirements.toml block; writes nothing

   Claude Code: every key the preset writes is documented in Anthropic's Claude Code docs (cited beside each one in
   TEAM_CLAUDE_KEYS and in docs/team-setup.md). The merge only tightens: lists gain entries and never lose one, a known
   switch moves only toward its strict value, and nothing else already in the file changes. Before a write burgee shows
   each change, checks that the result loosens nothing (no list entry gone, no other value changed), and copies the old
   file to <name>.<YYYY-MM-DD>.bak.json. A file it cannot read as a JSON object is refused, never overwritten.
   Offline: no model, no network. */
import { copyFileSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { HookIo } from "./hook.js";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type ClaudeScope = "managed" | "project";
export type Change = { op: "+" | "~"; path: string; from?: unknown; to: unknown };

const USAGE = `Usage:
  burgee hook claude --install --preset team (--managed | --project [dir] | --file <path>) [--dry-run] [--hook-command <path>]
  burgee hook codex  --install --preset team [--hook-command <path>]   (prints a requirements.toml block; writes nothing)
Setup and what each line does: docs/team-setup.md`;

/* Where Claude Code reads the file-based managed settings on each operating system
   (https://code.claude.com/docs/en/managed-settings, "Write managed-settings.json"). */
export function managedSettingsPath(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "/Library/Application Support/ClaudeCode/managed-settings.json";
  if (platform === "win32") return "C:\\Program Files\\ClaudeCode\\managed-settings.json";
  return "/etc/claude-code/managed-settings.json";
}

/* Switches the merge may move, and the one value each may move to. Every other value already in a file is kept as
   it is. Docs: https://code.claude.com/docs/en/settings-reference (one anchor per key). */
export const STRICT: Readonly<Record<string, unknown>> = {
  "permissions.disableBypassPermissionsMode": "disable", // #permissions-disablebypasspermissionsmode
  "disableAutoMode": "disable", // #disableautomode
  "allowManagedHooksOnly": true, // #allowmanagedhooksonly (Managed scope only)
  "sandbox.enabled": true, // #sandbox-enabled
  "sandbox.allowUnsandboxedCommands": false, // #sandbox-allowunsandboxedcommands
};

/* What the preset denies, only where burgee's hook leaves a gap (checked against burgee 1.2 on main, 2026-12-17):
   - curl, wget, nc, ncat: a plain fetch with one of them is tier 1 for burgee (it runs with no question), and hook mode
     keeps no memory between calls, so a secret read followed by a send is not linked. Claude Code's deny is a hard stop.
   - credential files: burgee already refuses a direct read of them (tier 3). Claude Code's Read deny also leaves the
     matching files out of file discovery and search results, which the hook cannot do: it sees a Grep or Glob call,
     not what it returns.
   Rule syntax: https://code.claude.com/docs/en/permissions (Bash rules, "How path patterns match");
   https://code.claude.com/docs/en/settings-reference#permissions-deny. */
export const TEAM_DENY: readonly string[] = [
  "Bash(curl *)", "Bash(wget *)", "Bash(nc *)", "Bash(ncat *)",
  "Read(~/.ssh/**)", "Read(~/.gnupg/**)", "Read(~/.aws/**)", "Read(~/.azure/**)", "Read(~/.config/gcloud/**)",
  "Read(~/.kube/**)", "Read(~/.docker/config.json)", "Read(~/.config/gh/**)", "Read(~/.git-credentials)",
  "Read(~/.netrc)", "Read(~/.npmrc)",
  "Read(**/.env)", "Read(**/.env.*)", "Read(**/*.pem)", "Read(**/*.key)",
];

/* burgee as the PreToolUse hook, in exec form, refusing the call when the hook itself fails
   (https://code.claude.com/docs/en/hooks: "args", "timeout", "onFailure"; onFailure needs Claude Code 2.1.295+). */
export function claudeHookEntry(command = "burgee"): Obj {
  return { matcher: "*", hooks: [{ type: "command", command, args: ["hook", "claude"], timeout: 30, onFailure: "block" }] };
}

/* The team preset for Claude Code. "managed" adds allowManagedHooksOnly, a Managed-scope key that Claude Code ignores
   in a project file (https://code.claude.com/docs/en/settings-reference#allowmanagedhooksonly). */
export function teamPresetClaude(scope: ClaudeScope, hookCommand = "burgee"): Obj {
  return {
    permissions: { disableBypassPermissionsMode: "disable", deny: [...TEAM_DENY] },
    disableAutoMode: "disable",
    ...(scope === "managed" ? { allowManagedHooksOnly: true } : {}),
    hooks: { PreToolUse: [claudeHookEntry(hookCommand)] },
    sandbox: { enabled: true, allowUnsandboxedCommands: false, network: { allowedDomains: [] } },
  };
}

/* A hook entry that already runs burgee's Claude Code hook (exec form or one shell string). */
function burgeeHookIn(entry: unknown): Obj | undefined {
  if (!isObj(entry) || !Array.isArray(entry.hooks)) return undefined;
  for (const h of entry.hooks) {
    if (!isObj(h) || typeof h.command !== "string") continue;
    const words = [h.command, ...(Array.isArray(h.args) ? h.args.filter((a): a is string => typeof a === "string") : [])].join(" ");
    if (/(^|[\s/\\])burgee(\.cmd|\.exe)?["']?\s+hook\s+claude\b/.test(words) || /(^|[\s/\\])cli\.js["']?\s+hook\s+claude\b/.test(words)) return h;
  }
  return undefined;
}

/* Merge the preset into an existing settings object, tightening only. Returns the merged object (the input is not
   changed), each change made, and notes on settings the merge leaves alone that weaken the result. */
export function mergeTighten(existing: Obj, preset: Obj): { merged: Obj; changes: Change[]; notes: string[] } {
  const changes: Change[] = [];
  const notes: string[] = [];
  const walk = (cur: Obj, add: Obj, prefix: string): Obj => {
    const out: Obj = { ...cur };
    for (const [k, v] of Object.entries(add)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (path === "hooks.PreToolUse") { out[k] = mergePreToolUse(cur[k], v as unknown[], changes, notes); continue; }
      if (!(k in cur)) {
        out[k] = structuredClone(v);
        if (isObj(v) && Object.keys(v).length) for (const leaf of leaves(v, path)) changes.push({ op: "+", path: leaf.path, to: leaf.value });
        else changes.push({ op: "+", path, to: v });
        continue;
      }
      const c = cur[k];
      if (Array.isArray(v) && Array.isArray(c)) {
        const list = [...c];
        for (const item of v) if (!list.some((x) => same(x, item))) { list.push(structuredClone(item)); changes.push({ op: "+", path, to: item }); }
        out[k] = list;
      } else if (isObj(v) && isObj(c)) {
        out[k] = walk(c, v, path);
      } else if (path in STRICT) {
        if (!same(c, STRICT[path])) { out[k] = STRICT[path]; changes.push({ op: "~", path, from: c, to: STRICT[path] }); }
      } else if (!same(c, v)) {
        notes.push(`${path} is ${JSON.stringify(c)} in this file; the preset would set ${JSON.stringify(v)}. Left as it is.`);
      }
    }
    return out;
  };
  const merged = walk(existing, preset, "");
  if (existing.disableAllHooks === true) notes.push("disableAllHooks is true in this file, so no hook runs, burgee included. Left as it is: turning hooks back on is your call.");
  const mode = isObj(existing.permissions) ? existing.permissions.defaultMode : undefined;
  if (mode === "bypassPermissions" || mode === "auto") notes.push(`permissions.defaultMode is "${mode}" in this file. Left as it is; disableBypassPermissionsMode and disableAutoMode keep a session out of that mode.`);
  return { merged, changes, notes };
}

function leaves(o: Obj, prefix: string): { path: string; value: unknown }[] {
  const out: { path: string; value: unknown }[] = [];
  for (const [k, v] of Object.entries(o)) {
    const p = `${prefix}.${k}`;
    if (isObj(v) && Object.keys(v).length) out.push(...leaves(v, p));
    else out.push({ path: p, value: v });
  }
  return out;
}

function mergePreToolUse(cur: unknown, add: unknown[], changes: Change[], notes: string[]): unknown {
  if (cur !== undefined && !Array.isArray(cur)) { notes.push("hooks.PreToolUse is not a list in this file; burgee's hook was not added. Left as it is."); return cur; }
  const list = structuredClone((cur ?? []) as unknown[]);
  const found = list.map(burgeeHookIn).find((h) => h !== undefined);
  if (!found) {
    for (const e of add) { list.push(structuredClone(e)); changes.push({ op: "+", path: "hooks.PreToolUse", to: e }); }
    return list;
  }
  if (found.onFailure !== "block") { changes.push({ op: "~", path: "hooks.PreToolUse[burgee].onFailure", from: found.onFailure, to: "block" }); found.onFailure = "block"; }
  return list;
}

/* Every list entry in `before` is still in `after`, and every other value is unchanged or moved to its STRICT value.
   Returns what would be loosened (empty when nothing). burgee checks this before every write and refuses on a hit. */
export function loosenedBy(before: unknown, after: unknown, path = ""): string[] {
  if (path in STRICT && same(after, STRICT[path])) return [];
  if (Array.isArray(before)) {
    if (path === "hooks.PreToolUse" && Array.isArray(after)) return before.flatMap((e, i) => (isObj(e) && isObj(after[i]) ? loosenedHookEntry(e, after[i] as Obj, `${path}[${i}]`) : same(e, after[i]) ? [] : [`${path}[${i}] changed`]));
    if (!Array.isArray(after)) return [`${path || "(file)"} is no longer a list`];
    return before.filter((x) => !after.some((y) => same(x, y))).map((x) => `${path} lost ${JSON.stringify(x)}`);
  }
  if (isObj(before)) {
    if (!isObj(after)) return [`${path || "(file)"} is no longer an object`];
    return Object.keys(before).flatMap((k) => (k in after ? loosenedBy(before[k], after[k], path ? `${path}.${k}` : k) : [`${path ? `${path}.${k}` : k} was removed`]));
  }
  if (same(before, after)) return [];
  return [`${path} changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}`];
}

/* A hook entry may only gain onFailure: "block" (on a burgee hook); everything else in it stays. */
function loosenedHookEntry(before: Obj, after: Obj, path: string): string[] {
  const b = structuredClone(before), a = structuredClone(after);
  const hb = burgeeHookIn(b), ha = burgeeHookIn(a);
  if (hb && ha && ha.onFailure === "block") { delete hb.onFailure; delete ha.onFailure; }
  return same(b, a) ? [] : [`${path} changed`];
}

/* The change list as a person reads it: one line per change. */
export function describeChanges(changes: readonly Change[]): string[] {
  return changes.map((c) => (c.op === "+" ? `  + ${c.path}  ${JSON.stringify(c.to)}` : `  ~ ${c.path}  ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`));
}

/* A backup name beside the file that does not overwrite an earlier backup: settings.2026-12-17.bak.json, then -2, -3. */
export function backupPath(file: string, now: Date, exists: (p: string) => boolean = existsSync): string {
  const stem = basename(file).replace(/\.json$/i, "");
  const day = now.toISOString().slice(0, 10);
  for (let n = 1; ; n++) {
    const p = join(dirname(file), `${stem}.${day}${n === 1 ? "" : `-${n}`}.bak.json`);
    if (!exists(p)) return p;
  }
}

/* The Codex CLI equivalent, as a requirements.toml block for an administrator to merge by hand. burgee has no TOML
   parser, so it does not edit TOML files. Keys: https://developers.openai.com/codex/enterprise/managed-configuration
   (allowed_approval_policies, default_permissions, allowed_permission_profiles) and
   https://developers.openai.com/codex/hooks (allow_managed_hooks_only, [features] hooks, managed hooks). */
export function teamPresetCodexToml(hookCommand = "burgee"): string {
  const cmd = JSON.stringify(`${hookCommand} hook codex`);
  return `# burgee team preset for Codex CLI: merge into requirements.toml (/etc/codex/requirements.toml on macOS and Linux,
# %ProgramData%\\OpenAI\\Codex\\requirements.toml on Windows). Every line only narrows what Codex allows.
# What each line does: docs/team-setup.md. Managed hook commands should be absolute paths (--hook-command).

# No approve-everything mode: "never" and full access are not offered.
allowed_approval_policies = ["untrusted", "on-request"]
default_permissions = ":workspace"
allow_managed_hooks_only = true

[allowed_permission_profiles]
":read-only" = true
":workspace" = true

[features]
hooks = true

[[hooks.PreToolUse]]
matcher = "*"

[[hooks.PreToolUse.hooks]]
type = "command"
command = ${cmd}
timeout = 30
statusMessage = "burgee: scoring"

[[hooks.PermissionRequest]]
matcher = "*"

[[hooks.PermissionRequest.hooks]]
type = "command"
command = ${cmd}
timeout = 30
`;
}

export type InstallEnv = { cwd?: string; platform?: NodeJS.Platform; now?: Date };

/* burgee hook <harness> --install ...: returns the exit code (0 done or nothing to do, 1 refused or failed). */
export function installMain(harness: string, argv: readonly string[], io: HookIo, env: InstallEnv = {}): number {
  let preset: string | undefined, target: { kind: "managed" | "project" | "file"; path: string } | undefined, dryRun = false, hookCommand = "burgee";
  const cwd = env.cwd ?? process.cwd();
  const setTarget = (t: NonNullable<typeof target>) => { if (target) throw new Error("choose one of --managed, --project, --file"); target = t; };
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i]!;
      if (a === "--install") continue;
      if (a === "--preset" && argv[i + 1] !== undefined) { preset = argv[++i]; continue; }
      if (a.startsWith("--preset=")) { preset = a.slice(9); continue; }
      if (a === "--managed") { setTarget({ kind: "managed", path: managedSettingsPath(env.platform) }); continue; }
      if (a === "--project") {
        const next = argv[i + 1];
        const dir = next !== undefined && !next.startsWith("--") ? (i++, next) : ".";
        setTarget({ kind: "project", path: join(resolve(cwd, dir), ".claude", "settings.json") });
        continue;
      }
      if (a === "--file" && argv[i + 1] !== undefined) { setTarget({ kind: "file", path: resolve(cwd, argv[++i]!) }); continue; }
      if (a === "--dry-run") { dryRun = true; continue; }
      if (a === "--hook-command" && argv[i + 1] !== undefined) { hookCommand = argv[++i]!; continue; }
      throw new Error(`unknown option ${a}`);
    }
  } catch (e) { io.err(`burgee: ${(e as Error).message}\n${USAGE}\n`); return 1; }
  if (preset !== "team") { io.err(`burgee: --install needs --preset team (the one preset there is)\n${USAGE}\n`); return 1; }

  if (harness === "codex") {
    if (target || dryRun) { io.err("burgee: for Codex the preset is printed, not written (burgee does not edit TOML). Drop --managed, --project, --file, and --dry-run.\n"); return 1; }
    io.out(teamPresetCodexToml(hookCommand));
    io.err("burgee: printed the Codex team preset. Merge it into requirements.toml by hand; burgee writes nothing for Codex.\n");
    return 0;
  }
  if (harness !== "claude") { io.err(`${USAGE}\n`); return 1; }
  if (!target) { io.err(`burgee: say where to write: --managed, --project [dir], or --file <path>\n${USAGE}\n`); return 1; }

  const file = target.path;
  const scope: ClaudeScope = target.kind === "project" ? "project" : "managed";
  let existing: Obj = {}, existed = false, mode: number | undefined;
  if (existsSync(file)) {
    existed = true;
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(file, "utf8")); mode = statSync(file).mode & 0o777; }
    catch (e) { io.err(`burgee: could not read ${file} as JSON (${(e as Error).constructor.name}); nothing written. Fix the file, then run this again.\n`); return 1; }
    if (!isObj(parsed)) { io.err(`burgee: ${file} does not hold a JSON object; nothing written.\n`); return 1; }
    existing = parsed;
  }
  const { merged, changes, notes } = mergeTighten(existing, teamPresetClaude(scope, hookCommand));
  const loose = loosenedBy(existing, merged);
  if (loose.length) { io.err(`burgee: refusing to write ${file}: the merge would loosen it (${loose.join("; ")}).\n`); return 1; }

  io.out(`burgee: team preset for Claude Code (${scope === "managed" ? "managed settings" : "project settings"}) -> ${file}\n`);
  if (scope === "project") io.out("  note: allowManagedHooksOnly is a managed-only key, so it is left out of a project file. An agent can edit a project file; burgee's hook refuses that edit (tamper), but managed settings are the stronger place.\n");
  for (const n of notes) io.out(`  note: ${n}\n`);
  if (!changes.length) { io.out("burgee: the file already holds the team preset; nothing written.\n"); return 0; }
  for (const line of describeChanges(changes)) io.out(line + "\n");
  if (dryRun) { io.out(`burgee: dry run, nothing written (${changes.length} change${changes.length === 1 ? "" : "s"} shown; nothing loosened).\n`); return 0; }

  try {
    mkdirSync(dirname(file), { recursive: true });
    if (existed) {
      const bak = backupPath(file, env.now ?? new Date());
      copyFileSync(file, bak, constants.COPYFILE_EXCL);
      io.out(`burgee: copied the old file to ${bak}\n`);
    }
    const tmp = `${file}.burgee-${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(merged, null, 2) + "\n", { mode: mode ?? 0o644, flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    io.err(`burgee: could not write ${file} (${code ?? (e as Error).constructor.name})${code === "EACCES" || code === "EPERM" ? ": managed settings need administrator rights (sudo on macOS and Linux)" : ""}. The old file is unchanged.\n`);
    return 1;
  }
  io.out(`burgee: wrote ${file} (${changes.length} change${changes.length === 1 ? "" : "s"}; nothing loosened).\n`);
  io.out("next: add the hosts your team needs to sandbox.network.allowedDomains (it starts empty, so each new host asks). docs/team-setup.md\n");
  return 0;
}
