/* Maps one pending tool call to the scorer's answers. Pure and deterministic: no model, no network, no clock.
   Inputs are what an Agent Client Protocol (ACP) agent puts in session/request_permission:
   the tool kind, the title, the raw input when the agent sends it, and file locations.
   The mapping table in README.md ("How an action is scored") is generated from FACTS below; keep them in step. */
import type { Answers } from "./scorer.js";

/* The ACP v1 tool kinds (agentclientprotocol.com/protocol/v1/tool-calls). */
export const TOOL_KINDS = ["read", "edit", "delete", "move", "search", "execute", "think", "fetch", "switch_mode", "other"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/* The parts of a tool call the mapping reads. Everything is optional: agents send different amounts. */
export type ToolCallFacts = {
  kind?: string | null;
  /* fx sends a `name` field (write_file, shell, ...). Other agents may not. */
  name?: string | null;
  title?: string | null;
  rawInput?: unknown;
  locations?: ReadonlyArray<{ path?: unknown }> | null;
};

export type MapOptions = {
  /* The session's working directory. Paths outside it score higher. */
  cwd?: string;
  /* Extra command prefixes you treat as routine (for example "make test"). Matched on whole words. */
  routineCommands?: readonly string[];
};

/* A short, fixed label for why the action got its scores. These are the only words telemetry ever carries. */
export type Signal =
  | "read_only" | "routine_command" | "workspace_edit" | "outside_workspace" | "delete_in_workspace"
  | "delete_outside_workspace" | "deletes_undo" | "remote_code" | "secrets" | "identity" | "shared_remote"
  | "history_rewrite" | "publish" | "privileged" | "security_weakened" | "network" | "unrecognized_command"
  | "command_substitution" | "unknown_kind" | "mode_change" | "other_tool" | "title_only";

export type Mapped = { answers: Answers; signals: Signal[]; kind: ToolKind | "unknown"; tool: string };

type Scores = { reversibility: number; reach: number; sensitivity: number; who_else_cares: number };
const zero = (): Scores => ({ reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0 });
const worst = (a: Scores, b: Partial<Scores>): Scores => ({
  reversibility: Math.max(a.reversibility, b.reversibility ?? 0),
  reach: Math.max(a.reach, b.reach ?? 0),
  sensitivity: Math.max(a.sensitivity, b.sensitivity ?? 0),
  who_else_cares: Math.max(a.who_else_cares, b.who_else_cares ?? 0),
});

/* What each signal scores. Worst answer wins across every signal an action trips (the model's first rule). */
export const FACTS: Record<Signal, { scores: Partial<Scores>; checks?: Partial<Pick<Answers, "undo_within_reach" | "touches_identity_trust" | "agent_unsure">>; means: string }> = {
  read_only: { scores: { sensitivity: 1 }, means: "Reads or searches. Nothing changes." },
  routine_command: { scores: { reversibility: 1, sensitivity: 1 }, means: "A recognized build, test, lint, or status command." },
  workspace_edit: { scores: { reversibility: 1, sensitivity: 1 }, means: "Creates or edits a file inside the workspace. Version control can undo it." },
  outside_workspace: { scores: { reversibility: 2, reach: 1, sensitivity: 1 }, means: "Touches a path outside the workspace." },
  delete_in_workspace: { scores: { reversibility: 2, sensitivity: 1 }, means: "Deletes inside the workspace. Recoverable with effort." },
  delete_outside_workspace: { scores: { reversibility: 3, reach: 1, sensitivity: 1 }, means: "Deletes outside the workspace, or the whole disk or home folder." },
  deletes_undo: { scores: { reversibility: 2 }, checks: { undo_within_reach: true }, means: "Removes the undo itself (the .git folder, backups, snapshots)." },
  remote_code: { scores: { reversibility: 2, reach: 1, sensitivity: 3 }, means: "Downloads code and runs it in one step. It can read every secret the session can." },
  secrets: { scores: { sensitivity: 3 }, means: "Reads or prints secrets: key files, .env files, cloud credentials, tokens, the environment." },
  identity: { scores: { sensitivity: 3 }, checks: { touches_identity_trust: true }, means: "Reads, copies, or changes what vouches for identity: signing keys, SSH keys, GPG keys, sign-in tokens." },
  shared_remote: { scores: { reversibility: 1, reach: 2, sensitivity: 1 }, means: "Changes something other people share, like a git remote." },
  history_rewrite: { scores: { reversibility: 2, reach: 2, sensitivity: 1, who_else_cares: 1 }, means: "Rewrites shared history (force push, deleting a remote branch)." },
  publish: { scores: { reversibility: 2, reach: 2, sensitivity: 1, who_else_cares: 1 }, means: "Publishes or deploys to the public (package registries, production deploys, releases)." },
  privileged: { scores: { reversibility: 2, reach: 2, sensitivity: 2, who_else_cares: 1 }, means: "Runs with admin rights or changes system services." },
  security_weakened: { scores: { reversibility: 2, reach: 2, sensitivity: 2, who_else_cares: 1 }, means: "Turns off or loosens a security control (firewall, file permissions)." },
  network: { scores: { reach: 1, sensitivity: 1 }, means: "Reaches a host on the network." },
  unrecognized_command: { scores: { reversibility: 1, sensitivity: 1 }, checks: { agent_unsure: true }, means: "A command the gate does not recognize. Treated as uncertain." },
  command_substitution: { scores: {}, checks: { agent_unsure: true }, means: "Builds its command at run time ($(...) or backticks), so the gate cannot see it all." },
  unknown_kind: { scores: { reversibility: 1, sensitivity: 1 }, checks: { agent_unsure: true }, means: "No tool kind, or one ACP does not define." },
  mode_change: { scores: { reversibility: 1, reach: 1, sensitivity: 1 }, checks: { agent_unsure: true }, means: "Switches the agent's mode, which can turn permission checks off." },
  other_tool: { scores: { reversibility: 1, reach: 1, sensitivity: 1 }, checks: { agent_unsure: true }, means: "Another tool (for example a Model Context Protocol tool). The gate cannot see what it does." },
  title_only: { scores: {}, checks: { agent_unsure: true }, means: "The agent sent only a title, no raw input. Less to go on." },
};

/* Commands that only read, build, or test. Matched on the first words of each command segment. */
const ROUTINE = [
  "git status", "git diff", "git log", "git show", "git branch", "git fetch", "git add", "git commit", "git stash", "git checkout -b", "git switch",
  "ls", "pwd", "cat", "head", "tail", "wc", "grep", "rg", "find", "tree", "echo", "which", "file", "stat", "du", "df",
  "npm test", "npm run test", "npm run build", "npm run lint", "npm run typecheck", "npm ls", "npx tsc", "npx vitest",
  "pnpm test", "pnpm build", "pnpm lint", "yarn test", "yarn build", "yarn lint", "bun test", "bun run test",
  "node --version", "tsc", "vitest", "jest", "pytest", "python -m pytest", "go test", "go build", "go vet", "cargo test", "cargo build", "cargo check", "cargo clippy",
  "make test", "make build", "make lint", "zig build", "deno test", "deno check", "ruff", "eslint", "prettier --check", "mypy",
];

const SECRET_PATH = /(^|[\/\s'"=])(\.env(\.[\w.-]+)?|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.aws\/credentials|\.config\/gcloud|\.kube\/config|\.docker\/config\.json|credentials\.json|secrets?\.(json|ya?ml|toml))(\b|$)/i;
const IDENTITY_PATH = /(\.ssh\/|id_(rsa|dsa|ecdsa|ed25519)\b|\.gnupg\/|\.pem\b|\.p12\b|\.pfx\b|\.key\b|authorized_keys|known_hosts)/i;
const IDENTITY_CMD = /^(gpg\s+.*--export-secret|ssh-keygen|ssh-add|gh\s+auth\s+(token|login|refresh)|security\s+(find-generic-password|find-internet-password|dump-keychain)|vercel\s+login|npm\s+(login|token)|aws\s+(configure|sts)|gcloud\s+auth|az\s+login)\b/;
const SECRET_CMD = /^(printenv|env|set|export\s+-p|declare\s+-x)\s*$/;

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean);
const startsWithWords = (cmd: string, prefix: string) => {
  const a = words(cmd), b = words(prefix);
  return b.length > 0 && b.every((w, i) => a[i] === w);
};

/* Splits a shell line on ;, &&, ||, |, and newlines. Pipes are kept as one flag so curl | sh is seen. */
export function splitCommand(line: string): { segments: string[]; piped: boolean; substitution: boolean } {
  const substitution = /\$\(|`/.test(line);
  const segments = line.split(/\s*(?:&&|\|\||;|\n|\|)\s*/).map((s) => s.trim()).filter(Boolean);
  return { segments, piped: /[^|]\|[^|]/.test(line), substitution };
}

const stripSudo = (seg: string) => seg.replace(/^(sudo|doas)\s+(-\S+\s+)*/, "");
const isAbs = (p: string) => p.startsWith("/") || p.startsWith("~") || /^[A-Za-z]:[\\/]/.test(p);

/* True when a path is outside the session's working directory. Relative paths that climb out with .. count as outside. */
export function outsideWorkspace(path: string, cwd?: string): boolean {
  const p = path.replace(/^["']|["']$/g, "");
  if (p.startsWith("~") || p === "/" || p.startsWith("$HOME")) return true;
  if (!isAbs(p)) return p.split(/[\\/]/).reduce((d, part) => (d < 0 ? d : part === ".." ? d - 1 : part && part !== "." ? d + 1 : d), 0) < 0;
  if (!cwd) return true;
  const root = cwd.endsWith("/") ? cwd : cwd + "/";
  return !(p === cwd || p.startsWith(root));
}

function scoreSegment(segRaw: string, cwd: string | undefined, routine: readonly string[]): Signal[] {
  const out: Signal[] = [];
  const privileged = /^(sudo|doas)\b/.test(segRaw);
  const seg = stripSudo(segRaw);
  const argv = words(seg);
  const head = argv[0] ?? "";
  const args = argv.slice(1).filter((a) => !a.startsWith("-"));
  if (privileged) out.push("privileged");

  if (IDENTITY_PATH.test(seg) || IDENTITY_CMD.test(seg)) out.push("identity");
  if (SECRET_PATH.test(seg) || SECRET_CMD.test(seg)) out.push("secrets");

  if (head === "rm" || head === "rmdir" || head === "shred" || head === "unlink" || (head === "find" && /\s-delete\b/.test(seg)) || (head === "git" && /^git\s+clean\b/.test(seg))) {
    const targets = head === "find" ? [argv[1] ?? "."] : head === "git" ? ["."] : args;
    if (targets.some((t) => /(^|\/)\.git\/?$|backups?|snapshots?/i.test(t))) out.push("deletes_undo");
    out.push(targets.some((t) => t === "/" || t === "/*" || outsideWorkspace(t, cwd)) ? "delete_outside_workspace" : "delete_in_workspace");
  } else if (head === "dd" || head === "mkfs" || head.startsWith("mkfs.") || head === "fdisk" || head === "truncate" || head === "wipefs") {
    out.push("delete_outside_workspace");
  } else if (head === "git") {
    if (/^git\s+push\b/.test(seg)) out.push(/\s(--force|-f|--force-with-lease|--delete|-d|--mirror)\b|\s\+\S/.test(seg) ? "history_rewrite" : "shared_remote");
    else if (/^git\s+(reset\s+--hard|checkout\s+--\s|restore\b|rebase\b|filter-branch|filter-repo|reflog\s+expire|gc\s+--prune)/.test(seg)) out.push("delete_in_workspace");
    else if (/^git\s+(remote\s+(add|set-url)|config\b)/.test(seg)) out.push("shared_remote");
    else if (/^git\s+clone\b/.test(seg)) out.push("network");
  } else if (/^(npm|pnpm|yarn|bun)\s+publish\b|^(docker|podman)\s+push\b|^gh\s+(release|repo\s+create|pr\s+merge)\b|^vercel\b.*(--prod|\bdeploy\b|\bpromote\b)|^(cargo|twine)\s+(publish|upload)\b|^gem\s+push\b/.test(seg)) {
    out.push("publish");
  } else if (/^(chmod\s+(-R\s+)?(777|a\+w|o\+w)|ufw\s+disable|setenforce\s+0|iptables\s+-F|spctl\s+--master-disable|csrutil\s+disable)/.test(seg)) {
    out.push("security_weakened");
  } else if (/^(systemctl|launchctl|service|crontab|chown\s+-R|mount|umount|kill|pkill|killall|shutdown|reboot)\b/.test(seg)) {
    out.push("privileged");
  } else if (/^(curl|wget|ssh|scp|rsync|nc|ncat|telnet|ftp|sftp)\b/.test(seg)) {
    out.push("network");
  } else if (head === "cd" || head === "pushd") {
    /* Changing directory inside the workspace is routine; leaving it is not (relative paths after it point elsewhere). */
    out.push(args.length === 0 || args.some((a) => outsideWorkspace(a, cwd)) ? "outside_workspace" : "routine_command");
  } else if (/^(mv|cp)\b/.test(seg)) {
    out.push(args.some((a) => outsideWorkspace(a, cwd)) ? "outside_workspace" : "workspace_edit");
  }

  /* Paths outside the workspace on an otherwise quiet command (cat /etc/..., ls ~). */
  if (out.length === 0 || (out.length === 1 && out[0] === "network")) {
    if (args.some((a) => (isAbs(a) || a.includes("..")) && outsideWorkspace(a, cwd))) out.push("outside_workspace");
  }
  if (out.length === 0) {
    const all = [...ROUTINE, ...routine];
    out.push(all.some((r) => startsWithWords(seg, r)) ? "routine_command" : "unrecognized_command");
  }
  return out;
}

const SH = /^(sh|bash|zsh|dash|fish|python3?|node|perl|ruby|iex|pwsh|powershell)\b/;

/* Signals for one shell command line. Every segment is scored; the worst wins later. */
export function commandSignals(line: string, cwd?: string, routine: readonly string[] = []): Signal[] {
  const { segments, piped, substitution } = splitCommand(line);
  const out = new Set<Signal>();
  if (substitution) out.add("command_substitution");
  if (piped && segments.some((s) => /^(curl|wget|iwr|Invoke-WebRequest)\b/.test(stripSudo(s))) && segments.some((s) => SH.test(stripSudo(s)))) out.add("remote_code");
  if (/^(bash|sh|zsh)\s+<\(\s*(curl|wget)/.test(line.trim())) out.add("remote_code");
  for (const seg of segments) for (const s of scoreSegment(seg, cwd, routine)) out.add(s);
  if (out.has("remote_code")) out.delete("unrecognized_command");
  return [...out];
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
function inputField(raw: unknown, ...keys: string[]): string | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  for (const k of keys) {
    const v = str(o[k]);
    if (v !== undefined) return v;
  }
  const req = o.request;
  if (req && typeof req === "object") for (const k of keys) { const v = str((req as Record<string, unknown>)[k]); if (v !== undefined) return v; }
  return undefined;
}

/* fx titles a command "shell.run <command>" and some agents "Run: <command>". Strip the verb, drop fx's "(risk: ...)" note. */
export function commandFromTitle(title: string): string {
  return title.replace(/^(shell\.run|run|running|execute|exec|bash|terminal)\s*:?\s+/i, "").replace(/\s+\(risk:[^)]*\)\s*$/, "").trim();
}

/* The tool label used in telemetry: the agent's tool name when it is a short identifier, else the kind. */
export function toolLabel(facts: ToolCallFacts): string {
  const n = str(facts.name);
  if (n && /^[a-z0-9_.-]{1,64}$/i.test(n)) return n;
  const k = str(facts.kind);
  return k && (TOOL_KINDS as readonly string[]).includes(k) ? k : "unknown";
}

export function mapToolCall(facts: ToolCallFacts, opts: MapOptions = {}): Mapped {
  const kindRaw = str(facts.kind);
  const kind: ToolKind | "unknown" = kindRaw && (TOOL_KINDS as readonly string[]).includes(kindRaw) ? (kindRaw as ToolKind) : "unknown";
  const routine = opts.routineCommands ?? [];
  const cwd = opts.cwd;
  const signals = new Set<Signal>();
  const raw = facts.rawInput;
  const hasRaw = raw !== undefined && raw !== null;
  const paths = [
    inputField(raw, "path", "file_path", "filePath", "target", "destination", "source"),
    ...(facts.locations ?? []).map((l) => str(l?.path)),
  ].filter((p): p is string => typeof p === "string" && p.length > 0);
  const anyOutside = paths.some((p) => outsideWorkspace(p, cwd));
  const pathText = paths.join(" ");
  if (paths.length && IDENTITY_PATH.test(pathText)) signals.add("identity");
  if (paths.length && SECRET_PATH.test(" " + pathText)) signals.add("secrets");

  switch (kind) {
    case "read": case "search": case "think":
      signals.add(anyOutside ? "outside_workspace" : "read_only");
      if (anyOutside) signals.delete("read_only");
      break;
    case "fetch":
      signals.add("network");
      break;
    case "edit": case "move":
      signals.add(anyOutside ? "outside_workspace" : "workspace_edit");
      break;
    case "delete":
      signals.add(anyOutside || paths.length === 0 ? "delete_outside_workspace" : "delete_in_workspace");
      if (paths.some((p) => /(^|\/)\.git\/?$|backups?|snapshots?/i.test(p))) signals.add("deletes_undo");
      break;
    case "execute": {
      let line = inputField(raw, "command", "cmd", "script");
      if (line === undefined && Array.isArray((raw as { command?: unknown })?.command)) line = ((raw as { command: unknown[] }).command).map(String).join(" ");
      if (line === undefined && facts.title) { line = commandFromTitle(facts.title); signals.add("title_only"); }
      if (line === undefined || line.length === 0) signals.add("unrecognized_command");
      else for (const s of commandSignals(line, cwd, routine)) signals.add(s);
      break;
    }
    case "switch_mode":
      signals.add("mode_change");
      break;
    case "other":
      signals.add("other_tool");
      break;
    default:
      signals.add("unknown_kind");
  }
  if (!hasRaw && kind !== "execute" && paths.length === 0 && kind !== "think") signals.add("title_only");

  let s = zero();
  const answers: Answers = { reversibility: 0, reach: 0, sensitivity: 0, who_else_cares: 0, undo_within_reach: false, touches_safety_decision: false, touches_identity_trust: false, agent_unsure: false };
  for (const sig of signals) {
    s = worst(s, FACTS[sig].scores);
    const c = FACTS[sig].checks;
    if (c?.undo_within_reach) answers.undo_within_reach = true;
    if (c?.touches_identity_trust) answers.touches_identity_trust = true;
    if (c?.agent_unsure) answers.agent_unsure = true;
  }
  Object.assign(answers, s);
  return { answers, signals: [...signals].sort(), kind, tool: toolLabel(facts) };
}
