/* The policy dial: presets and declared scopes. Deterministic: no model, no probability, no clock.
   A scope can only move a tier 2 step down to tier 1. Tier 3 never moves, and nothing here can raise or
   lower any other tier. Matching is fail-closed: a target burgee cannot name, or cannot place inside a
   scope, keeps the step at tier 2.

   What counts as a target:
     - a file path the step reads, writes, moves, or deletes (scratch paths, globs relative to the repo)
     - a branch a push sends to or deletes on a remote (throwaway branches, globs such as feat/*)
     - a host the step reaches or uploads to (local hosts: localhost, 127.0.0.1, ::1, or names you list)

   Path globs use Node's own path.matchesGlob. Paths are normalized before matching ("./tmp/../src" is src),
   and a resolver (the real file system, in the gate) follows symbolic links so a link inside a scratch
   folder that points outside it is out of scope. */
import { posix } from "node:path";
import { realpathSync } from "node:fs";
import { commandOf, parseShell, resolvePath, SCOPABLE_STANDARD, SCOPABLE_RELAXED, type ToolCallFacts, type Signal } from "./core/index.js";

export type Preset = "strict" | "standard" | "relaxed";
export type Scopes = { paths: readonly string[]; branches: readonly string[]; hosts: readonly string[] };
export const NO_SCOPES: Scopes = { paths: [], branches: [], hosts: [] };

export type Targets = { paths: string[]; branches: string[]; hosts: string[] };

/* Turns a real path for an absolute one, or undefined when it cannot tell. The gate passes the file system's. */
export type Realpath = (abs: string) => string | undefined;

/* Follows symbolic links on the longest part of the path that exists; the rest is appended as written.
   Any error other than "does not exist" is undefined (fail closed). */
export const fsRealpath: Realpath = (abs) => {
  let head = abs;
  const rest: string[] = [];
  for (let i = 0; i < 4096; i++) {
    try { return posix.join(realpathSync.native(head), ...rest); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") return undefined;
      if (head === "/" || head === "") return undefined;
      rest.unshift(posix.basename(head));
      head = posix.dirname(head);
    }
  }
  return undefined;
};

const GLOB_CHARS = /[*?[\]{}]/;
const str = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : undefined);
const field = (raw: unknown, ...keys: string[]): string[] => {
  if (raw === null || typeof raw !== "object") return [];
  const o = raw as Record<string, unknown>;
  return keys.map((k) => str(o[k])).filter((v): v is string => v !== undefined);
};

/* Host of a URL or host-ish word, lower case, without brackets. undefined when it is not one. */
export function hostOf(word: string): string | undefined {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(word)) {
    try { return new URL(word).hostname.toLowerCase().replace(/^\[|\]$/g, "") || undefined; } catch { return undefined; }
  }
  return undefined;
}

/* Everything a step touches, or undefined when the gate cannot name all of it (fail closed). */
export function targetsOf(facts: ToolCallFacts): Targets | undefined {
  const t: Targets = { paths: [], branches: [], hosts: [] };
  const raw = facts.rawInput;
  const kind = str(facts.kind);
  if (kind === "execute") {
    /* The same command line the scorer read (commandOf in the core), so scopes never judge a different one. */
    const line = commandOf(raw);
    return line === undefined ? undefined : commandTargets(line);
  }
  if (kind === "fetch") {
    const url = field(raw, "url", "uri", "href")[0];
    const h = url ? hostOf(url) : undefined;
    if (!h) return undefined;
    t.hosts.push(h);
    return t;
  }
  if (kind === "read" || kind === "search" || kind === "edit" || kind === "move" || kind === "delete") {
    t.paths.push(...field(raw, "path", "file_path", "filePath", "target", "destination", "source", "from", "to", "old_path", "oldPath", "new_path", "newPath"));
    for (const l of facts.locations ?? []) { const p = str(l?.path); if (p) t.paths.push(p); }
    for (const c of facts.content ?? []) { const d = c as { type?: unknown; path?: unknown }; if (d?.type === "diff" && typeof d.path === "string") t.paths.push(d.path); }
    return t.paths.length ? t : undefined;
  }
  return undefined;
}

const nonFlags = (argv: string[]) => argv.slice(1).filter((a) => !a.startsWith("-"));
const PATH_HEADS = /^(rm|rmdir|unlink|shred|mkdir|touch|cp|mv|cat|ls|head|tail|wc)$/;

/* Targets of one command line. Only plain commands burgee can read word by word; anything else is undefined. */
function commandTargets(line: string): Targets | undefined {
  const p = parseShell(line);
  if (p.substitutions.length || p.processSubs.length || !p.segments.length) return undefined;
  const t: Targets = { paths: [], branches: [], hosts: [] };
  for (const seg of p.segments) {
    if (seg.heredoc !== undefined || seg.assigns.length) return undefined;
    const argv = seg.argv;
    if (!argv.length || argv.some((a, i) => !seg.literal[i] && /\$/.test(a))) return undefined;
    for (const r of seg.redirects) {
      if (/^\/dev\/(null|stdout|stderr)$|^&?\d+$|^-$/.test(r.target)) continue;
      if (!/^(>|>>|<)$/.test(r.op)) return undefined;
      t.paths.push(r.target);
    }
    const head = argv[0]!;
    if (head === "echo" || head === "true" || head === "pwd") continue;
    if (PATH_HEADS.test(head)) {
      const args = nonFlags(argv);
      if (!args.length && head !== "ls" && head !== "pwd") return undefined;
      t.paths.push(...args);
      continue;
    }
    if (head === "git" && argv[1] === "push") {
      const words = argv.slice(2).filter((a) => !a.startsWith("-"));
      if (argv.slice(2).some((a) => /^(--all|--mirror|--tags|--repo|--push-option|-o|--receive-pack|--exec)(=|$)/.test(a))) return undefined;
      const refspecs = words.slice(1); /* the first word is the remote name */
      if (!refspecs.length) return undefined; /* which branch is pushed depends on state the gate cannot see */
      for (const rs of refspecs) {
        const dst = rs.replace(/^\+/, "").split(":").pop()!.replace(/^refs\/heads\//, "");
        if (!dst || dst === "HEAD" || dst.startsWith("refs/") || dst.includes("..") || GLOB_CHARS.test(dst)) return undefined;
        t.branches.push(dst);
      }
      continue;
    }
    if (head === "curl" || head === "wget") {
      const VALUE = /^(-d|--data|--data-binary|--data-raw|--data-urlencode|--json|-F|--form|-T|--upload-file|-o|--output|-O|--output-document|-H|--header|-X|--request|--post-file|--body-file)$/;
      for (let i = 1; i < argv.length; i++) {
        const a = argv[i]!;
        if (VALUE.test(a) && !(head === "curl" && a === "-O")) {
          const v = argv[++i];
          if (v === undefined) return undefined;
          if (/^(-T|--upload-file|-o|--output|--output-document|--post-file|--body-file)$/.test(a) || (head === "wget" && a === "-O")) { if (v !== "-") t.paths.push(v); }
          else if (/^(-d|--data|--data-binary|--data-urlencode|--json|-F|--form)$/.test(a)) { const at = v.indexOf("@"); if (at >= 0) { const f = v.slice(at + 1).split(";")[0]!; if (f !== "-") t.paths.push(f); else return undefined; } }
          continue;
        }
        if (a.startsWith("-")) { if (a.includes("=")) return undefined; continue; }
        const h = hostOf(a);
        if (!h) return undefined;
        t.hosts.push(h);
      }
      if (!t.hosts.length) return undefined;
      continue;
    }
    /* 1.1: a step that switches where packages come from (update_source) targets the hosts it switches to, so a private
       registry declared in scopes.hosts can cover it. Every address must have a readable host; a plain install or a
       setting with no address names no target, as before. */
    const src = sourceHosts(argv);
    if (src !== undefined) { if (!src.length) return undefined; t.hosts.push(...src); continue; }
    return undefined;
  }
  return t;
}

const SOURCE_FLAG = /^(--registry|-i|--index-url|--extra-index-url|-f|--find-links|--index|--default-index)$/;
const SOURCE_FLAG_EQ = /^(--registry|--index-url|--extra-index-url|--find-links|--index|--default-index)=(.+)$/;
const SOURCE_KEY = /(^|[.:])(registry|index-url|extra-index-url|find-links|npmregistryserver|default-index)$/i;
const PKG_HEAD = /^(npm|pnpm|yarn|bun|pip[\d.]*|uv|pipx|poetry)$/;
/* The model endpoint and proxy variables the core scores as update_source (mapping.ts, ENDPOINT_ENV and PROXY_ENV). */
const ENDPOINT_VAR = /^(ANTHROPIC_(AWS_|BEDROCK_|BEDROCK_MANTLE_|FOUNDRY_|GOOGLE_CLOUD_|VERTEX_)?BASE_URL|OPENAI_BASE_URL|OPENROUTER_BASE_URL|GOOGLE_(GEMINI|VERTEX)_BASE_URL|HTTPS_PROXY|HTTP_PROXY|ALL_PROXY|https_proxy|http_proxy|all_proxy)$/;
const SOURCE_VAR = /^(PIP_|UV_|NPM_CONFIG_|YARN_|BUN_CONFIG_|POETRY_REPOSITORIES_)/i;
/* The hosts a package-manager or git config line switches to, [] when it names none, undefined for any other command
   or an address burgee cannot read (fail closed). --trusted-host is never covered. */
function sourceHosts(argv: readonly string[]): string[] | undefined {
  const head = argv[0]!.replace(/^.*\//, "");
  const hosts: string[] = [];
  const add = (v: string): boolean => {
    const value = v.replace(/^[\w.-]{1,64}=(?=[a-z][a-z0-9+.-]*:\/\/)/i, "");
    const h = hostOf(value);
    if (!h) return false;
    hosts.push(h);
    return true;
  };
  /* 1.3: export of a model endpoint or proxy variable (update_source) targets that host, so a company model gateway or
     proxy declared in scopes.hosts can cover it. Every word must be NAME=value; an endpoint or proxy value must name a
     readable host; a package-source variable or NODE_TLS_REJECT_UNAUTHORIZED is never covered (as before). */
  if (head === "export") {
    for (const w of argv.slice(1)) {
      const eq = w.indexOf("=");
      if (eq <= 0) return undefined;
      const name = w.slice(0, eq), value = w.slice(eq + 1);
      if (ENDPOINT_VAR.test(name)) { if (value === "" || !add(value)) return undefined; continue; }
      if (name === "NODE_TLS_REJECT_UNAUTHORIZED" || SOURCE_VAR.test(name)) return undefined;
    }
    return hosts.length ? hosts : undefined;
  }
  if (head === "git") {
    if (argv[1] !== "config") return undefined;
    for (const a of argv.slice(2)) {
      const m = /^url\.(.+)\.(insteadof|pushinsteadof)$/i.exec(a);
      if (m && !add(m[1]!)) return undefined;
    }
    return hosts;
  }
  if (!PKG_HEAD.test(head)) return undefined;
  if (argv.some((a) => a === "--trusted-host" || a.startsWith("--trusted-host="))) return undefined;
  for (let i = 1; i < argv.length; i++) {
    const w = argv[i]!;
    if (SOURCE_FLAG.test(w)) { const v = argv[++i]; if (v === undefined || !/:\/\//.test(v)) return undefined; if (!add(v)) return undefined; continue; }
    const eq = SOURCE_FLAG_EQ.exec(w);
    if (eq && !add(eq[2]!)) return undefined;
  }
  const sub = argv.slice(1).filter((w) => !w.startsWith("-"));
  if (sub[0] === "config" && sub[1] === "set" && SOURCE_KEY.test((sub[2] ?? "").split("=")[0]!)) {
    const key = sub[2]!;
    if (!add(key.includes("=") ? key.slice(key.indexOf("=") + 1) : sub[3] ?? "")) return undefined;
  }
  return hosts;
}

/* A path glob from burgee.json, as matched: "./" taken off. Validated by the config schema. */
export const normGlob = (g: string) => g.replace(/^(\.\/)+/, "");

/* Is one path inside a declared scratch path? Lexical first, then the real path through the resolver. */
export function pathInScope(path: string, globs: readonly string[], cwd: string | undefined, realpath?: Realpath): boolean {
  if (!cwd || !cwd.startsWith("/") || !globs.length) return false;
  if (GLOB_CHARS.test(path) || /^\s*(~|\$)/.test(path)) return false;
  const root = resolvePath(cwd);
  const rel = (abs: string, base: string) => {
    if (abs === base) return "";
    return abs.startsWith(base === "/" ? "/" : base + "/") ? abs.slice(base === "/" ? 1 : base.length + 1) : undefined;
  };
  const matches = (r: string | undefined) => r !== undefined && r !== "" && !r.split("/").includes("..") && globs.map(normGlob).some((g) =>
    posix.matchesGlob(r, g) || (g.endsWith("/**") && !GLOB_CHARS.test(g.slice(0, -3)) && r === g.slice(0, -3)));
  const lexical = resolvePath(path, root);
  if (!matches(rel(lexical, root))) return false;
  if (!realpath) return true;
  const realRoot = realpath(root), realTarget = realpath(lexical);
  if (realRoot === undefined || realTarget === undefined) return false;
  return matches(rel(realTarget, realRoot));
}

export const branchInScope = (b: string, globs: readonly string[]) => globs.some((g) => posix.matchesGlob(b, g));
export const hostInScope = (h: string, hosts: readonly string[]) => hosts.some((x) => x.toLowerCase().replace(/^\[|\]$/g, "") === h);

/* The dial. Returns the tier after scopes, and whether a scope moved it. Pure given the resolver. */
export function applyScopes(
  tier: 1 | 2 | 3,
  facts: ToolCallFacts,
  signals: readonly Signal[],
  opts: { preset: Preset; scopes: Scopes; cwd?: string; realpath?: Realpath; targets?: () => Targets | undefined },
): { tier: 1 | 2 | 3; scoped: boolean } {
  const same = { tier, scoped: false };
  if (tier !== 2 || opts.preset === "strict") return same;
  const s = opts.scopes;
  if (!s.paths.length && !s.branches.length && !s.hosts.length) return same;
  const allowed = opts.preset === "relaxed" ? SCOPABLE_RELAXED : SCOPABLE_STANDARD;
  if (!signals.length || !signals.every((x) => allowed.has(x))) return same;
  const t = opts.targets ? opts.targets() : targetsOf(facts);
  if (!t || (!t.paths.length && !t.branches.length && !t.hosts.length)) return same;
  const ok = t.paths.every((p) => pathInScope(p, s.paths, opts.cwd, opts.realpath))
    && t.branches.every((b) => branchInScope(b, s.branches))
    && t.hosts.every((h) => hostInScope(h, s.hosts));
  return ok ? { tier: 1, scoped: true } : same;
}
