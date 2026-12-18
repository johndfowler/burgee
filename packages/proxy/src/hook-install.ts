/* burgee hook <harness> --install --preset team: one command that pairs the harness's own permission settings with
   burgee as its pre-action hook, so a team starts with both on day one.

     burgee hook claude --install --preset team --managed           the system managed-settings.json (needs admin rights)
     burgee hook claude --install --preset team --project [dir]     <dir>/.claude/settings.json (default: this folder)
     burgee hook claude --install --preset team --file <path>       the managed preset, written to a file you choose
     burgee hook codex  --install --preset team --managed --hook-command /abs/burgee   Codex's system requirements.toml
     burgee hook codex  --install --preset team --file <path> --hook-command /abs/burgee  the same, to a file you choose
     burgee hook codex  --install --preset team                     prints the requirements.toml preset; writes nothing

   Claude Code: every key the preset writes is documented in Anthropic's Claude Code docs (cited beside each one in
   TEAM_CLAUDE_KEYS and in docs/team-setup.md). The merge only tightens: lists gain entries and never lose one, a known
   switch moves only toward its strict value, and nothing else already in the file changes. Before a write burgee shows
   each change, checks that the result loosens nothing (no list entry gone, no other value changed), and copies the old
   file to <name>.<YYYY-MM-DD>.bak.json. A file it cannot read as a JSON object is refused, never overwritten.
   Codex: the same rules for requirements.toml (read and written with smol-toml; see the Codex section below), backed
   up as <name>.<YYYY-MM-DD>.bak.toml; a file that is not valid TOML is refused, never overwritten.
   Offline: no model, no network. */
import { copyFileSync, constants, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, resolve, win32 } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import type { HookIo } from "./hook.js";

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export type ClaudeScope = "managed" | "project";
export type Change = { op: "+" | "~"; path: string; from?: unknown; to: unknown };

const USAGE = `Usage:
  burgee hook claude --install --preset team (--managed | --project [dir] | --file <path>) [--dry-run] [--hook-command <path>]
  burgee hook codex  --install --preset team [--managed | --file <path>] [--dry-run] [--hook-command <absolute path>]
                     (no target: prints the requirements.toml preset and writes nothing)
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

/* A backup name beside the file that does not overwrite an earlier backup: settings.2026-12-17.bak.json, then -2, -3
   (requirements.2026-12-17.bak.toml for a TOML file). */
export function backupPath(file: string, now: Date, exists: (p: string) => boolean = existsSync): string {
  const ext = /^\.toml$/i.test(extname(file)) ? ".toml" : ".json";
  const stem = basename(file).replace(/\.(json|toml)$/i, "");
  const day = now.toISOString().slice(0, 10);
  for (let n = 1; ; n++) {
    const p = join(dirname(file), `${stem}.${day}${n === 1 ? "" : `-${n}`}.bak${ext}`);
    if (!exists(p)) return p;
  }
}

/* ---------------------------------------------------------------------------------------------------------------
   Codex CLI: the same team preset in Codex's admin-enforced requirements.toml. Every key is documented on OpenAI's
   pages (checked 2026-12-17), cited beside each one here and in docs/team-setup.md:
     https://developers.openai.com/codex/enterprise/managed-configuration   (approval, sandbox, profiles, deny-read,
                                                                             command rules, network requirements)
     https://developers.openai.com/codex/config-reference#requirementstoml  (the requirements.toml key list)
     https://developers.openai.com/codex/hooks                              (managed hooks, [features] hooks)
   TOML is read and written with smol-toml (DEPENDENCIES.md); burgee does not parse TOML itself. The merge only
   tightens, as for Claude Code, with one difference Codex needs: allowed_* lists are allowlists, so for them a
   narrower list is the tighter one, and the merge may only remove values, never add one. */

/* Where Codex reads the system requirements file
   (https://developers.openai.com/codex/enterprise/managed-configuration, "Locations and precedence"). */
export function codexRequirementsPath(platform: NodeJS.Platform = process.platform, env: Record<string, string | undefined> = process.env): string {
  if (platform === "win32") return win32.join(env.ProgramData ?? "C:\\ProgramData", "OpenAI", "Codex", "requirements.toml");
  return "/etc/codex/requirements.toml";
}

/* Allowlists: a value the preset does not allow is removed; nothing is ever added to an existing list. */
export const CODEX_ALLOWLISTS: Readonly<Record<string, readonly string[]>> = {
  allowed_approval_policies: ["untrusted", "on-request"], // no "never" (approve everything); example on the managed-configuration page
  allowed_sandbox_modes: ["read-only", "workspace-write"], // no "danger-full-access"; for deployments that still use sandbox_mode
  allowed_web_search_modes: ["cached"], // no live search; "disabled" is always allowed. Hosted search never reaches a hook.
};

/* Switches the merge may move, and the one value each may move to. */
export const CODEX_STRICT: Readonly<Record<string, unknown>> = {
  "allow_managed_hooks_only": true, // config-reference: skips user, project, session, and plugin hooks
  "features.hooks": true, // hooks page: pins hooks on, so a user cannot turn them off
  "network_proxy.enabled": true, // config-reference: starts the managed command network proxy
  "experimental_network.enabled": true, // the documented alias of [network_proxy]; one name per file
};

/* Credential files under the home folder, the same as the Claude Code preset's home-folder Read deny rules (path form
   "~/..." from the managed-configuration page, "Enforce deny-read requirements"). The Claude preset's any-depth globs
   for .env, .env.*, .pem, and .key files are left out: Codex CLI 0.178.0 on Linux refuses to start a session with a
   glob that starts at the root folder ("cannot be safely expanded; use a pattern with a non-root directory prefix",
   checked 2026-12-17 against the real CLI, offline), and a glob under "~" is expanded by a scan of the home folder
   with no depth limit before the sandbox starts. burgee's hook still refuses a direct read of those files (tier 3). */
export const CODEX_DENY_READ: readonly string[] = [
  "~/.ssh", "~/.gnupg", "~/.aws", "~/.azure", "~/.config/gcloud", "~/.kube", "~/.docker/config.json", "~/.config/gh",
  "~/.git-credentials", "~/.netrc", "~/.npmrc",
];

/* curl, wget, nc, ncat forbidden, as the Claude Code preset's Bash deny rules. Requirements rules may only prompt or
   forbid, and merge with .rules files so the most restrictive decision wins ("Enforce command rules from requirements"). */
export const CODEX_PREFIX_RULES: readonly Obj[] = [
  { pattern: [{ any_of: ["curl", "wget", "nc", "ncat"] }], decision: "forbidden", justification: "Team preset: network fetch tools are not run by the agent. Ask an administrator to allow what you need." },
];

/* The hook command line for Codex: the program, quoted when its path has a space, then "hook codex". */
export function codexHookCommand(program = "burgee"): string {
  return `${/\s/.test(program) ? JSON.stringify(program) : program} hook codex`;
}

const isAbsoluteOn = (p: string, platform: NodeJS.Platform) => (platform === "win32" ? win32.isAbsolute(p) : posix.isAbsolute(p));

/* The team preset for Codex's requirements.toml. Managed hooks need a managed hook folder (config-reference, "hooks":
   "Requires a managed hook directory"); it is the folder of an absolute --hook-command, and left out otherwise. */
export function teamPresetCodex(hookProgram = "burgee", platform: NodeJS.Platform = process.platform): Obj {
  const cmd = codexHookCommand(hookProgram);
  const dir = isAbsoluteOn(hookProgram, platform) ? (platform === "win32" ? win32.dirname(hookProgram) : posix.dirname(hookProgram)) : undefined;
  const handler = (status?: string): Obj => ({ type: "command", command: cmd, timeout: 30, ...(status ? { statusMessage: status } : {}) });
  return {
    allowed_approval_policies: [...CODEX_ALLOWLISTS.allowed_approval_policies!],
    allowed_sandbox_modes: [...CODEX_ALLOWLISTS.allowed_sandbox_modes!],
    allowed_web_search_modes: [...CODEX_ALLOWLISTS.allowed_web_search_modes!],
    default_permissions: ":workspace",
    allow_managed_hooks_only: true,
    allowed_permission_profiles: { ":read-only": true, ":workspace": true },
    features: { hooks: true },
    permissions: { filesystem: { deny_read: [...CODEX_DENY_READ] } },
    rules: { prefix_rules: structuredClone(CODEX_PREFIX_RULES) as Obj[] },
    network_proxy: { enabled: true },
    hooks: {
      ...(dir ? { [platform === "win32" ? "windows_managed_dir" : "managed_dir"]: dir } : {}),
      PreToolUse: [{ matcher: "*", hooks: [handler("burgee: scoring")] }],
      PermissionRequest: [{ matcher: "*", hooks: [handler()] }],
    },
  };
}

/* Key order and the object kind do not matter; values do. */
const canon = (x: unknown): unknown => (Array.isArray(x) ? x.map(canon) : isObjLike(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, canon(x[k])])) : x);
const isObjLike = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const eq = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

/* Parsed TOML as plain values. smol-toml gives tables without a prototype and dates as objects; a date or a very large
   integer is refused (requirements.toml documents none), so nothing is rewritten in a form burgee did not check. */
export function plainToml(x: unknown, path = ""): unknown {
  if (Array.isArray(x)) return x.map((v, i) => plainToml(v, `${path}[${i}]`));
  if (x instanceof Date || (x && typeof x === "object" && "toISOString" in x)) throw new Error(`${path || "(file)"} holds a date or time value`);
  if (typeof x === "bigint") throw new Error(`${path || "(file)"} holds an integer too large to rewrite exactly`);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, plainToml(v, path ? `${path}.${k}` : k)]));
  return x;
}

/* A hook group that already runs burgee's Codex hook. */
function burgeeCodexHookIn(entry: unknown): boolean {
  if (!isObj(entry) || !Array.isArray(entry.hooks)) return false;
  return entry.hooks.some((h) => isObj(h) && typeof h.command === "string" && /(^|[\s/\\"'])(burgee(\.cmd|\.exe)?|cli\.js)["']?\s+hook\s+codex\b/.test(h.command));
}

/* Merge the Codex preset into an existing requirements object, tightening only. */
export function mergeTightenCodex(existing: Obj, preset: Obj): { merged: Obj; changes: Change[]; notes: string[] } {
  const changes: Change[] = [];
  const notes: string[] = [];
  const add = structuredClone(preset);
  /* One name per file for the network table: use the alias the file already has. */
  if ("experimental_network" in existing && !("network_proxy" in existing) && "network_proxy" in add) { add.experimental_network = add.network_proxy; delete add.network_proxy; }
  const left = (path: string, c: unknown, v: unknown) => notes.push(`${path} is ${JSON.stringify(c)} in this file; the preset would set ${JSON.stringify(v)}. Left as it is.`);
  const walk = (cur: Obj, adding: Obj, prefix: string): Obj => {
    const out: Obj = { ...cur };
    for (const [k, v] of Object.entries(adding)) {
      const path = prefix ? `${prefix}.${k}` : k;
      const c = cur[k];
      if (path === "hooks.PreToolUse" || path === "hooks.PermissionRequest") {
        if (c !== undefined && !Array.isArray(c)) { notes.push(`${path} is not a list in this file; burgee's hook was not added. Left as it is.`); continue; }
        const list = structuredClone((c ?? []) as unknown[]);
        if (!list.some(burgeeCodexHookIn)) for (const e of v as unknown[]) { list.push(structuredClone(e)); changes.push({ op: "+", path, to: e }); }
        out[k] = list;
        continue;
      }
      if (path === "default_permissions") continue; // decided after the profiles, below
      if (!(k in cur)) {
        out[k] = structuredClone(v);
        if (isObj(v) && Object.keys(v).length && path !== "allowed_permission_profiles") for (const leaf of leaves(v, path)) changes.push({ op: "+", path: leaf.path, to: leaf.value });
        else changes.push({ op: "+", path, to: v });
        continue;
      }
      if (path in CODEX_ALLOWLISTS) {
        if (!Array.isArray(c)) { left(path, c, v); continue; }
        const keep = c.filter((x) => (v as unknown[]).some((y) => eq(x, y)));
        if (!keep.length) { notes.push(`${path} is ${JSON.stringify(c)} in this file and allows none of ${JSON.stringify(v)}; narrowing it would leave nothing. Left as it is.`); continue; }
        if (keep.length < c.length) { out[k] = keep; changes.push({ op: "~", path, from: c, to: keep }); }
        continue;
      }
      if (path === "allowed_permission_profiles") {
        if (!isObj(c)) { left(path, c, v); continue; }
        const t: Obj = { ...c };
        for (const [name, allowed] of Object.entries(c)) {
          if (allowed === true && name === ":danger-full-access") { t[name] = false; changes.push({ op: "~", path: `${path}.${JSON.stringify(name)}`, from: true, to: false }); }
        }
        const missing = Object.keys(v as Obj).filter((n) => t[n] !== true);
        if (missing.length) notes.push(`${path} in this file does not allow ${missing.join(", ")}; the preset adds no profile to an existing list. Left as it is.`);
        out[k] = t;
        continue;
      }
      if (Array.isArray(v) && Array.isArray(c)) {
        const list = [...c];
        for (const item of v) if (!list.some((x) => eq(x, item))) { list.push(structuredClone(item)); changes.push({ op: "+", path, to: item }); }
        out[k] = list;
      } else if (isObj(v) && isObj(c)) {
        out[k] = walk(c, v, path);
      } else if (path in CODEX_STRICT) {
        if (!eq(c, CODEX_STRICT[path])) { out[k] = CODEX_STRICT[path]; changes.push({ op: "~", path, from: c, to: CODEX_STRICT[path] }); }
      } else if (!eq(c, v)) {
        left(path, c, v);
      }
    }
    return out;
  };
  const merged = walk(existing, add, "");
  /* default_permissions: set only when the file has none and the merged profile list allows the preset's default. */
  if ("default_permissions" in add) {
    const profiles = merged.allowed_permission_profiles;
    if ("default_permissions" in existing) { if (!eq(existing.default_permissions, add.default_permissions)) left("default_permissions", existing.default_permissions, add.default_permissions); }
    else if (isObj(profiles) && profiles[add.default_permissions as string] === true) { merged.default_permissions = add.default_permissions; changes.push({ op: "+", path: "default_permissions", to: add.default_permissions }); }
    else notes.push(`default_permissions is not set, and allowed_permission_profiles does not allow ${JSON.stringify(add.default_permissions)}; not set.`);
  }
  const hooks = isObj(existing.hooks) ? existing.hooks : undefined;
  const dirKey = isObj(add.hooks) ? (["managed_dir", "windows_managed_dir"].find((d) => d in (add.hooks as Obj))) : undefined;
  if (!dirKey && !(hooks && ("managed_dir" in hooks || "windows_managed_dir" in hooks))) notes.push("hooks.managed_dir is not set: Codex loads managed hooks only from a managed hook folder. Pass --hook-command with an absolute path.");
  const feats = existing.features;
  if (isObj(feats) && feats.hooks === false) notes.push("features.hooks was false in this file, so no hook ran, burgee included; the preset pins it to true.");
  return { merged, changes, notes };
}

/* What the Codex merge would loosen (empty when nothing): an allowlist that gained a value, a profile turned back on,
   a list entry gone, a key removed, or another value changed other than to its strict value. */
export function loosenedByCodex(before: unknown, after: unknown, path = ""): string[] {
  if (path in CODEX_STRICT && eq(after, CODEX_STRICT[path])) return [];
  if (path in CODEX_ALLOWLISTS && Array.isArray(before)) {
    if (!Array.isArray(after)) return [`${path} is no longer a list`];
    return after.filter((x) => !before.some((y) => eq(x, y))).map((x) => `${path} gained ${JSON.stringify(x)}`);
  }
  if (path.startsWith("allowed_permission_profiles.") && before === true && after === false) return [];
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [`${path || "(file)"} is no longer a list`];
    return before.filter((x) => !after.some((y) => eq(x, y))).map((x) => `${path} lost ${JSON.stringify(x)}`);
  }
  if (isObj(before)) {
    if (!isObj(after)) return [`${path || "(file)"} is no longer a table`];
    return Object.keys(before).flatMap((k) => (k in after ? loosenedByCodex(before[k], after[k], path ? `${path}.${k}` : k) : [`${path ? `${path}.${k}` : k} was removed`]));
  }
  return eq(before, after) ? [] : [`${path} changed from ${JSON.stringify(before)} to ${JSON.stringify(after)}`];
}

/* The printed form: a short header, then the same TOML burgee writes. */
export function teamPresetCodexToml(hookProgram = "burgee", platform: NodeJS.Platform = process.platform): string {
  const abs = isAbsoluteOn(hookProgram, platform);
  return `# burgee team preset for Codex: requirements.toml (${codexRequirementsPath(platform, {})}).
# Every line only narrows what Codex allows. What each line does, with OpenAI's docs: docs/team-setup.md.
# Write or merge it with: burgee hook codex --install --preset team --managed --hook-command /absolute/path/to/burgee
${abs ? "" : "# Managed hooks need an absolute command and its folder as [hooks] managed_dir; pass --hook-command.\n"}
${stringifyToml(teamPresetCodex(hookProgram, platform))}`;
}

function installCodex(target: { kind: "managed" | "file"; path: string } | undefined, dryRun: boolean, hookProgram: string, io: HookIo, env: InstallEnv): number {
  const platform = env.platform ?? process.platform;
  if (!target) {
    io.out(teamPresetCodexToml(hookProgram, platform));
    io.err("burgee: printed the Codex team preset; nothing written. To write or merge it: --managed or --file <path>, with --hook-command /absolute/path/to/burgee.\n");
    return 0;
  }
  if (!isAbsoluteOn(hookProgram, platform)) { io.err("burgee: Codex runs managed hooks from a managed hook folder, so the hook needs an absolute path: add --hook-command /absolute/path/to/burgee (for example the output of `command -v burgee`). Nothing written.\n"); return 1; }
  const file = target.path;
  let existing: Obj = {}, existed = false, mode: number | undefined, raw = "";
  if (existsSync(file)) {
    existed = true;
    try { raw = readFileSync(file, "utf8"); existing = plainToml(parseToml(raw)) as Obj; mode = statSync(file).mode & 0o777; }
    catch (e) { io.err(`burgee: could not read ${file} as TOML (${(e as Error).message.split("\n")[0]}); nothing written. Fix the file, then run this again.\n`); return 1; }
  }
  const { merged, changes, notes } = mergeTightenCodex(existing, teamPresetCodex(hookProgram, platform));
  const text = stringifyToml(merged) + "\n";
  let reread: unknown;
  try { reread = plainToml(parseToml(text)); } catch (e) { io.err(`burgee: refusing to write ${file}: the result did not read back (${(e as Error).message.split("\n")[0]}).\n`); return 1; }
  const loose = [...loosenedByCodex(existing, merged), ...(eq(reread, merged) ? [] : ["the written file would not read back as the merged values"])];
  if (loose.length) { io.err(`burgee: refusing to write ${file}: the merge would loosen it (${loose.join("; ")}).\n`); return 1; }

  io.out(`burgee: team preset for Codex (requirements.toml) -> ${file}\n`);
  for (const n of notes) io.out(`  note: ${n}\n`);
  if (!changes.length) { io.out("burgee: the file already holds the team preset; nothing written.\n"); return 0; }
  for (const line of describeChanges(changes)) io.out(line + "\n");
  if (existed && /^\s*#|[^"'\n]#/m.test(raw)) io.out("  note: comments in this file are not carried over (the file is written from its values); the backup keeps them.\n");
  if (dryRun) { io.out(`burgee: dry run, nothing written (${changes.length} change${changes.length === 1 ? "" : "s"} shown; nothing loosened).\n`); return 0; }
  const wrote = writeAtomic(file, text, existed, mode, env, io);
  if (wrote !== 0) return wrote;
  io.out(`burgee: wrote ${file} (${changes.length} change${changes.length === 1 ? "" : "s"}; nothing loosened).\n`);
  io.out("next: install burgee in the managed hook folder on each machine (Codex does not copy it), and add your hosts under [network_proxy.domains] (it starts with none). docs/team-setup.md\n");
  return 0;
}

export type InstallEnv = { cwd?: string; platform?: NodeJS.Platform; now?: Date; env?: Record<string, string | undefined> };

/* Back up the old file (never over an earlier backup), write the new one under a temporary name, move it into place. */
function writeAtomic(file: string, text: string, existed: boolean, mode: number | undefined, env: InstallEnv, io: HookIo): number {
  try {
    mkdirSync(dirname(file), { recursive: true });
    if (existed) {
      const bak = backupPath(file, env.now ?? new Date());
      copyFileSync(file, bak, constants.COPYFILE_EXCL);
      io.out(`burgee: copied the old file to ${bak}\n`);
    }
    const tmp = `${file}.burgee-${process.pid}.tmp`;
    writeFileSync(tmp, text, { mode: mode ?? 0o644, flag: "wx" });
    renameSync(tmp, file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    io.err(`burgee: could not write ${file} (${code ?? (e as Error).constructor.name})${code === "EACCES" || code === "EPERM" ? ": managed settings need administrator rights (sudo on macOS and Linux)" : ""}. The old file is unchanged.\n`);
    return 1;
  }
  return 0;
}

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
    if (target?.kind === "project") { io.err("burgee: Codex has no project-level requirements: a project's .codex/config.toml holds defaults a user can change, and its hooks need trusting. Use --managed or --file <path>.\n"); return 1; }
    if (dryRun && !target) { io.err("burgee: --dry-run needs --managed or --file <path> for Codex (without one the preset is only printed).\n"); return 1; }
    const t = target?.kind === "managed" ? { kind: "managed" as const, path: codexRequirementsPath(env.platform, env.env) } : (target as { kind: "file"; path: string } | undefined);
    return installCodex(t, dryRun, hookCommand, io, env);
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

  const wrote = writeAtomic(file, JSON.stringify(merged, null, 2) + "\n", existed, mode, env, io);
  if (wrote !== 0) return wrote;
  io.out(`burgee: wrote ${file} (${changes.length} change${changes.length === 1 ? "" : "s"}; nothing loosened).\n`);
  io.out("next: add the hosts your team needs to sandbox.network.allowedDomains (it starts empty, so each new host asks). docs/team-setup.md\n");
  return 0;
}
