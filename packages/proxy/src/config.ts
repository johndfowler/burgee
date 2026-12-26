/* burgee.json: validated with Zod, strict (unknown keys are an error, so a typo never silently loosens the gate). */
import { readFileSync, existsSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_BUDGET, DEFAULT_HAND_BACK_AT, DEFAULT_MAX_DRIFT, TOOL_KINDS, isFullAccessMode, type BudgetConfig, type HandBackConfig, type Plan, type PolicyConfig } from "./core/index.js";
import { DEFAULT_INTENT_ALGORITHMS, INTENT_ALGORITHMS, type IntentSettings } from "./intent-token.js";
import { replayStoreNextTo } from "./intent-replay.js";
import { applyPennantsFromConfig } from "./pennants.js";

export const DEFAULT_REMOTE_URL = "https://mcp.johndfowler.com/mcp";

const httpsOrLoopback = z.string().url().refine((u) => {
  const url = new URL(u);
  return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname));
}, "must be https, or http on a loopback address");

const points = z.number().int().min(0).max(1_000_000);

/* A scratch path: a glob relative to the repo (./tmp/**, build/**). Never absolute, never climbing out with "..",
   never starting with a wildcard (so "**" cannot declare the whole repo scratch). */
const scratchGlob = z.string().min(1).max(200).refine((g) => {
  const n = g.replace(/^(\.\/)+/, "");
  if (!n || n.startsWith("/") || n.startsWith("~") || n.includes("\\") || /^[A-Za-z]:/.test(n) || n.includes("$")) return false;
  const parts = n.split("/");
  return !parts.includes("..") && !parts.includes(".") && !/[*?[\]{}]/.test(parts[0]!);
}, "must be a glob relative to the repo, such as ./tmp/**: not absolute, no \"..\", and not starting with a wildcard");
/* A throwaway branch glob (feat/*, scratch/**). Never a bare wildcard, never main or master. */
const branchGlob = z.string().min(1).max(200).refine((g) => !/^[*?[{]/.test(g) && !/\.\./.test(g) && !["main", "master"].some((b) => posix.matchesGlob(b, g)),
  "must be a branch name or glob that starts with a fixed prefix, such as feat/*");
/* A host name or address matched exactly (no wildcards). */
const hostName = z.string().min(1).max(253).regex(/^(\[?[0-9a-fA-F:]+\]?|[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)$/, "must be a host name or address, without wildcards");

/* A command prefix in a plan: plain words, no shell operators or expansions (a prefix is matched word by word). */
const commandPrefix = z.string().min(1).max(200).refine((c) => c.trim().length > 0 && !/[;&|<>()$`\\'"*?[\]{}~\n]/.test(c),
  "must be plain words, such as \"rm -rf\" or \"npm test\": no quotes, operators, wildcards, or $");

/* One allowed action in a declared plan. At least one of kinds or commands. */
export const PlanActionSchema = z.strictObject({
  kinds: z.array(z.enum(TOOL_KINDS)).max(16).optional(),
  commands: z.array(commandPrefix).max(100).optional(),
  paths: z.array(scratchGlob).max(100).optional(),
  branches: z.array(branchGlob).max(100).optional(),
  hosts: z.array(hostName).max(100).optional(),
}).refine((a) => (a.kinds?.length ?? 0) + (a.commands?.length ?? 0) > 0, "a plan action needs kinds or commands");

/* An ISO 8601 date and time with a zone (2026-12-11T18:00:00Z or 2026-12-11T13:00:00-05:00). */
const isoWithZone = z.iso.datetime({ offset: true });

/* A plan envelope file, written by a translation step outside burgee (a person, a script, or a model) for one task.
   Plain JSON in this version: burgee checks its shape, not who wrote it. Signed intent tokens are a next step. */
export const PlanEnvelopeSchema = z.strictObject({
  typ: z.literal("burgee-plan+json"),
  /* A short label for the task, for the person reading the file. burgee never sends it anywhere. */
  task: z.string().max(500).optional(),
  /* When the plan stops counting. Like the exp claim of an intent token: bound it to how long the task should take. */
  expires_at: isoWithZone.optional(),
  actions: z.array(PlanActionSchema).min(1).max(200),
});
export type PlanEnvelope = z.infer<typeof PlanEnvelopeSchema>;

export const PRESETS = ["strict", "standard", "relaxed"] as const;

/* 1.0 item 31: burgee.json schema version 1 is frozen for 1.x. Keys can be added in a minor release; removing or renaming
   one waits for 2.0, after at least one minor release with a deprecation warning (DEPRECATED_KEYS, empty today). */
export const CONFIG_SCHEMA_VERSION = 1 as const;
/* Keys that still work but will go in 2.0: dotted path -> what to use instead. Empty in 1.0.0; the first deprecation adds
   its warning with it (docs/UPGRADING.md keeps the table). */
export const DEPRECATED_KEYS: Readonly<Record<string, string>> = {};

export const ConfigSchema = z.strictObject({
  /* 1.0 item 31: an editor hint (the published JSON Schema); burgee does not read it. */
  $schema: z.string().optional(),
  /* 1.0 item 31: the settings schema version. Left out means 1. Any other value is refused: this burgee reads version 1. */
  version: z.literal(CONFIG_SCHEMA_VERSION).optional(),
  budget: z.strictObject({
    cap: points.default(DEFAULT_BUDGET.cap),
    points: z.strictObject({ "1": points.default(DEFAULT_BUDGET.points[1]), "2": points.default(DEFAULT_BUDGET.points[2]) }).default({ "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] }),
    /* Hand back near the cap: once this fraction of the cap is spent, the next call that costs points goes to a person
       with a spend summary, once. Above 0 and below 1; null turns it off. The cap's hard stop is unchanged. */
    handBackAt: z.number().gt(0).lt(1).nullable().default(DEFAULT_HAND_BACK_AT),
    /* Budget v2 (1.2, opt-in): a local file that keeps the budget across restarts, with reserve then settle and a lock
       shared by every burgee that names it (budget-state.ts). Relative to the settings file. Left out or null (the
       default): the budget is kept in memory, as before. A file burgee cannot use refuses every call that costs points. */
    stateFile: z.string().min(1).max(500).nullable().optional(),
  }).default({ cap: DEFAULT_BUDGET.cap, points: { "1": DEFAULT_BUDGET.points[1], "2": DEFAULT_BUDGET.points[2] }, handBackAt: DEFAULT_HAND_BACK_AT }),
  whenNoPerson: z.enum(["deny", "forward"]).default("deny"),
  allowAlways: z.enum(["downgrade", "pass"]).default("downgrade"),
  routineCommands: z.array(z.string().min(1).max(200)).max(200).default([]),
  /* The dial. "standard" (default) is today's behavior. "strict" ignores routineCommands and scopes and always turns
     "allow for this session" into "allow once". "relaxed" also lets scopes cover force pushes to throwaway branches. */
  preset: z.enum(PRESETS).default("standard"),
  /* Declared places where a tier 2 step may drop to tier 1 (standard and relaxed only). Tier 3 never moves. */
  scopes: z.strictObject({
    paths: z.array(scratchGlob).max(100).default([]),
    branches: z.array(branchGlob).max(100).default([]),
    hosts: z.array(hostName).max(100).default([]),
  }).default({ paths: [], branches: [], hosts: [] }),
  /* A declared plan for one task (just-in-time, task-scoped permission). Inline actions, or an envelope file (relative to
     burgee.json), not both. Inside the plan a tier 2 step may drop to tier 1 like a scope; outside it a tier 1 step asks
     a person (outside: "ask") or is only marked (outside: "note"). Tier 3 never moves. Off when absent. */
  plan: z.strictObject({
    actions: z.array(PlanActionSchema).max(200).optional(),
    envelope: z.string().min(1).max(500).optional(),
    expiresAt: isoWithZone.optional(),
    outside: z.enum(["ask", "note"]).default("ask"),
    /* A signed intent token (intent+jwt, draft-chen-oauth-agent-intent-token-05) that carries the plan, verified offline
       at start against local public keys. It can only narrow: with actions or an envelope too, a call must be inside
       both. An invalid or expired token is ignored (fail closed to this file's own plan, or none) and its reason recorded. */
    intentToken: z.strictObject({
      /* The compact token, in a file relative to burgee.json. burgee guards it like burgee.json (tier 3 to change). */
      file: z.string().min(1).max(500),
      /* A JSON Web Key Set (JWK Set) file of the issuer's public keys, relative to burgee.json. Never fetched. */
      keys: z.string().min(1).max(500),
      issuer: z.string().min(1).max(500),
      /* This gate's identifier; the token's aud must name it. */
      audience: z.string().min(1).max(500),
      /* Explicit allowlist of asymmetric algorithms. "none" and symmetric algorithms (HS256) cannot be listed. */
      algorithms: z.array(z.enum(INTENT_ALGORITHMS)).min(1).max(INTENT_ALGORITHMS.length).default([...DEFAULT_INTENT_ALGORITHMS]),
      /* When set, the token's client_id must be this. */
      clientId: z.string().min(1).max(200).optional(),
      /* The published maximum lifetime (exp - iat), in seconds. A longer-lived token is refused. */
      maxLifetimeSeconds: z.number().int().min(1).max(86_400).default(3600),
      clockToleranceSeconds: z.number().int().min(0).max(300).default(0),
      /* Require cnf.jkt to name this burgee's ledger key (proof of possession; needs the ledger on). false accepts a
         token without cnf, which the draft forbids (a bearer token); use it only for a local trial. */
      requireCnf: z.boolean().default(true),
      /* The local record of used token ids (hashes only), relative to burgee.json. A token is claimed there once; the
         same token (or issuer and jti) on a later run is refused as replayed. Default: next to the decision ledger
         (<ledger>.intent-used.json). With no ledger and no replayStore, every token is refused (no_replay_store). */
      replayStore: z.string().min(1).max(500).optional(),
      /* A saved Status List Token (statuslist+jwt, draft-ietf-oauth-status-list-21), relative to burgee.json, signed by
         a key in keys. Never fetched: the operator saves a fresh copy. A token whose status entry is revoked or
         suspended, or whose list is missing, stale, or invalid, is refused (the gate runs on this file's own plan). */
      statusList: z.string().min(1).max(500).optional(),
      /* With statusList: refuse a token that names no status entry. */
      requireStatus: z.boolean().default(false),
      /* With statusList: the oldest list accepted, in seconds after its iat (a shorter ttl in the list wins). */
      statusMaxAgeSeconds: z.number().int().min(60).max(7 * 86_400).default(86_400),
    }).optional(),
    /* Hand back to the person on drift: a call outside the plan (or past its expiry) pauses and goes to a person with a
       plain summary, planned versus actual; after maxDrift such calls the session is stopped. On by default when a plan
       is present, off by default with outside: "note". */
    returnToUser: z.strictObject({
      enabled: z.boolean().optional(),
      maxDrift: z.number().int().min(0).max(10_000).default(DEFAULT_MAX_DRIFT),
    }).optional(),
  }).refine((p) => !(p.actions !== undefined && p.envelope !== undefined), "plan needs actions or envelope, not both")
    .refine((p) => p.actions !== undefined || p.envelope !== undefined || p.intentToken !== undefined, "plan needs actions, an envelope, or an intentToken")
    .refine((p) => p.envelope === undefined || p.expiresAt === undefined, "with an envelope, the expiry comes from the envelope's expires_at")
    .refine((p) => !(p.outside === "note" && p.returnToUser?.enabled === true), "outside: \"note\" only marks calls outside the plan; it cannot also hand them back (returnToUser.enabled)")
    .optional(),
  /* Let the agent run in a mode that skips permission questions (full access, yolo, bypass). Off by default: burgee refuses. */
  allowFullAccess: z.boolean().default(false),
  /* Self-check (integrity.ts): pin the SHA-256 of burgee's own settings and program files at start, check them before
     each decision, and refuse every action once one changed. On by default. false turns it off (this file is pinned too,
     so turning it off takes a restart). */
  selfCheck: z.boolean().default(true),
  /* No status line and no one-line notes on stderr. Same as --quiet or BURGEE_QUIET=1. */
  quiet: z.boolean().default(false),
  /* After this many deletes in a row, refuse every further delete in the session. null turns the tripwire off.
     retriesAfterRefusal (1.2, opt-in): after an action is refused, this many more tries at an action that hits the same
     deciding rule stop the session (retry_tripwire). 0 stops it at the refusal. null (the default) turns it off. */
  tripwire: z.strictObject({
    deletesInARow: z.number().int().min(1).max(10_000).nullable().default(5),
    retriesAfterRefusal: z.number().int().min(0).max(10_000).nullable().default(null),
  }).default({ deletesInARow: 5, retriesAfterRefusal: null }),
  /* An action the agent ran without asking. Tier 2 and up is always reported; from haltAtTier up the session is stopped. null: report only. */
  unasked: z.strictObject({ haltAtTier: z.union([z.literal(2), z.literal(3)]).nullable().default(3) }).default({ haltAtTier: 3 }),
  /* MCP pinning (1.2, on by default, a tightening): pin "session" pins each session's first MCP server list (names and
     how each is reached) and each server's first tool list (names, when its tools/list crosses the ACP connection). A
     server added or changed, or a tool added, later in the session makes the session run as if the preset were strict,
     and a call to a tool that appeared mid-session is scored at least like an unknown tool. Names only, never
     descriptions or behavior. "off" ignores the lists, as before 1.2. */
  mcp: z.strictObject({ pin: z.enum(["session", "off"]).default("session") }).default({ pin: "session" }),
  /* The rotate list (1.1): when a session saw a secret, print which kinds of credential to rotate when it stops or ends.
     report: false hides the printed list and its status-line notes only; the ledger records and events are unchanged,
     and no decision depends on it. */
  exposure: z.strictObject({ report: z.boolean().default(true) }).default({ report: true }),
  /* The outcome check (1.1, ADR 0020). Each prompt turn gets a signed "turn" record (counts only) whenever the ledger is
     on, whatever these say. claimCheck "phrases" also reads the agent's final message of the turn, in memory only, for a
     short fixed list of success phrases, and keeps one code (claimed, not_claimed, unscanned); "off" (the default) never
     reads agent text. onMismatch "fail" makes burgee exit 1 at the end when a turn claimed success while a failed step
     stayed unresolved (needs claimCheck "phrases"); "note" (the default) only records and reports it. No decision
     depends on either key. */
  outcomes: z.strictObject({
    claimCheck: z.enum(["off", "phrases"]).default("off"),
    onMismatch: z.enum(["note", "fail"]).default("note"),
  }).default({ claimCheck: "off", onMismatch: "note" }),
  scoring: z.strictObject({
    mode: z.enum(["local", "remote"]).default("local"),
    url: httpsOrLoopback.default(DEFAULT_REMOTE_URL),
    timeoutMs: z.number().int().min(100).max(30_000).default(3000),
    /* fingerprintTools digest of the server's score_action; null skips the drift check (your own server while you build it). */
    pin: z.string().regex(/^[A-Za-z0-9_-]{16,128}$/).nullable().optional(),
  }).default({ mode: "local", url: DEFAULT_REMOTE_URL, timeoutMs: 3000 }),
  /* Optional remote Tier-2 approval server (for example the viewer's durable Workflow approvals). Sends BURGEE_AGENT_TOKEN as a bearer token. */
  approvals: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(1000).max(86_400_000).default(14_400_000),
    /* Opt-in, off by default (ADR 0021): send the reviewer a display line for the operation burgee will answer (the
       editor prompt's Runs, Target and Rule parts), bound to the decision. Off keeps the closed-set body (ADR 0004).
       The approval server must accept it (the viewer: BURGEE_APPROVAL_DISPLAY=1), or every approval is rejected. */
    display: z.boolean().optional(),
  }).optional(),
  /* Optional Workload Authorization Grant (draft-carleton-workload-authz-grant-02). When set, burgee exchanges the
     grant at tokenEndpoint for a short-lived access token and sends that, instead of BURGEE_AGENT_TOKEN, to the
     approval and event URLs; the session budget is kept per agent. No usable token means every remote approval is
     "reject" (never a fallback to the static token). */
  wag: z.strictObject({
    tokenEndpoint: httpsOrLoopback,
    /* RFC 8707 resource for the access token. Default: the origin of approvals.url (or events.url). */
    resource: httpsOrLoopback.optional(),
    /* Where the platform puts the grant: an environment variable (removed from the agent's environment) or a file. */
    assertionEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).default("BURGEE_WAG_ASSERTION"),
    assertionFile: z.string().min(1).max(4096).optional(),
    scope: z.string().regex(/^[\x21\x23-\x5B\x5D-\x7E]+( [\x21\x23-\x5B\x5D-\x7E]+)*$/).max(1000).optional(),
    timeoutMs: z.number().int().min(100).max(30_000).default(5000),
  }).optional(),
  /* The decision ledger: a signed, hash-chained JSON Lines track record of every decision (see ledger.ts). Paths are
     relative to the working directory. keyFile defaults to <path>.key (created with mode 0600 on first use). false turns
     it off, even when --trace-file would otherwise turn it on. Absent: off, unless --ledger or --trace-file is given. */
  ledger: z.union([z.literal(false), z.strictObject({
    path: z.string().min(1).max(4096),
    keyFile: z.string().min(1).max(4096).optional(),
    /* 1.0 item 11: a signed checkpoint record after every N decisions (verify checks its count). */
    checkpointEvery: z.number().int().min(1).max(1_000_000).optional(),
    /* #243: at start, when the file already holds this many records, close it (decisions.000001.jsonl) and go on in a
       new file linked to it. Off by default: one file grows. */
    rotateEvery: z.number().int().min(2).max(10_000_000).optional(),
    /* 1.0 item 10: the person or team the receipts name (recorded only as a 16-hex hash). Default: the OS user name. */
    principal: z.string().min(1).max(200).optional(),
  })]).optional(),
  /* The framework manifest (framework-manifest.ts): framework records and intel packs this project holds itself to, by
     id, each with options that can only add requirements. `burgee drill --check burgee.json` checks them, and every host
     enforces them at run time: the ACP gate and `burgee acs` refuse to start when one fails, and the Claude Code and Codex
     hooks refuse every call while it fails. Ids are checked against the program's own list there. */
  frameworks: z.record(
    z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be a framework or pack id, such as csa-redteam").max(64),
    z.strictObject({
      /* Fail when a drill case in the framework's own corpus is cited by no entry. */
      failOnUnmapped: z.boolean().default(false),
      /* Drill case ids that must exist and pass in this record or pack. */
      require: z.array(z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(120)).max(500).default([]),
    }).default({ failOnUnmapped: false, require: [] }),
  ).refine((m) => Object.keys(m).length <= 32, "at most 32 frameworks").optional(),
  /* Pennants (docs/pennants.md): signed update packs that only tighten the built-in rules. Local files only, relative to
     burgee.json, each with its signature beside it (<file>.sig); nothing is fetched. A pack that is unsigned, signed by a
     key this burgee does not pin, fails its check, or would loosen anything is refused whole, with one line on stderr,
     and the gate keeps the base set (fail closed). Left out or empty: the built-in rules, exactly as before. */
  pennants: z.strictObject({
    files: z.array(z.string().min(1).max(500)).max(64).default([]),
  }).optional(),
  /* Optional non-blocking decision/notice sink (for example the viewer's POST /api/decisions). Closed-set attributes only. */
  events: z.strictObject({
    url: httpsOrLoopback,
    timeoutMs: z.number().int().min(100).max(30_000).default(2000),
    /* "burgee" (default): burgee's own closed-set schema. "ocsf": the same fields as OCSF 1.10.0 API Activity records
       (docs/ocsf.md). Either way only fixed labels and numbers leave the machine. */
    format: z.enum(["burgee", "ocsf"]).default("burgee"),
    /* Send only some events: decisions of these kinds, at or above this tier; notices: false drops notices. */
    include: z.strictObject({
      decisions: z.array(z.enum(["allow", "forward", "deny"])).min(1).max(3).optional(),
      minTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
      notices: z.boolean().optional(),
    }).optional(),
  }).optional(),
}).refine((c) => c.budget.points["2"] >= c.budget.points["1"], { message: "budget.points.2 must be at least budget.points.1", path: ["budget", "points"] })
  .refine((c) => !c.wag || Boolean(c.wag.resource || c.approvals || c.events), { message: "wag needs approvals.url, events.url, or wag.resource", path: ["wag"] });

export type GateConfig = z.infer<typeof ConfigSchema>;

export function parseConfig(input: unknown): GateConfig {
  const v = input !== null && typeof input === "object" ? (input as { version?: unknown }).version : undefined;
  if (v !== undefined && v !== CONFIG_SCHEMA_VERSION) throw new Error(`burgee: burgee.json "version" is ${JSON.stringify(v)}; this burgee reads settings version ${CONFIG_SCHEMA_VERSION}`);
  const r = ConfigSchema.safeParse(input ?? {});
  if (r.success) return r.data;
  /* An unknown key gets a plain message with the closest known key, so a typo is easy to fix (fail closed either way). */
  for (const issue of r.error.issues) {
    if (issue.code !== "unrecognized_keys") continue;
    const known = knownKeysAt(issue.path);
    const parts = issue.keys.map((k) => { const s = closest(k, known); return `"${[...issue.path, k].join(".")}"${s ? ` (did you mean "${[...issue.path, s].join(".")}"?)` : ""}`; });
    throw new Error(`burgee: unknown key${issue.keys.length === 1 ? "" : "s"} in burgee.json: ${parts.join(", ")}`);
  }
  throw r.error;
}

/* The published JSON Schema of burgee.json (draft 2020-12), generated from ConfigSchema. Committed as burgee.schema.json. */
export function configJsonSchema(): Record<string, unknown> {
  const s = z.toJSONSchema(ConfigSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  return { ...s, $id: "https://raw.githubusercontent.com/johndfowler/burgee/main/burgee.schema.json", title: "burgee.json (settings schema version 1)" };
}

let schemaCache: Record<string, unknown> | undefined;
function knownKeysAt(path: readonly PropertyKey[]): string[] {
  schemaCache ??= z.toJSONSchema(ConfigSchema, { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  let nodes: Record<string, unknown>[] = [schemaCache];
  for (const p of path) {
    const next: Record<string, unknown>[] = [];
    const expand = (n: Record<string, unknown>): void => {
      for (const k of ["anyOf", "oneOf", "allOf"]) for (const x of (n[k] as Record<string, unknown>[] | undefined) ?? []) expand(x);
      const props = n.properties as Record<string, Record<string, unknown>> | undefined;
      if (props && typeof p === "string" && props[p]) next.push(props[p]!);
      const items = n.items as Record<string, unknown> | undefined;
      if (items && typeof p === "number") next.push(items);
      const add = n.additionalProperties;
      if (add && typeof add === "object" && typeof p === "string" && !props?.[p]) next.push(add as Record<string, unknown>);
    };
    nodes.forEach(expand);
    nodes = next;
  }
  const keys = new Set<string>();
  const collect = (n: Record<string, unknown>): void => {
    for (const k of ["anyOf", "oneOf", "allOf"]) for (const x of (n[k] as Record<string, unknown>[] | undefined) ?? []) collect(x);
    for (const k of Object.keys((n.properties as object | undefined) ?? {})) keys.add(k);
  };
  nodes.forEach(collect);
  return [...keys];
}

/* The known key closest to a typo, by edit distance (at most a third of its length, and at least 1), or undefined. */
function closest(word: string, known: readonly string[]): string | undefined {
  const dist = (a: string, b: string): number => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0]![j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1]!.toLowerCase() === b[j - 1]!.toLowerCase() ? 0 : 1));
    return d[a.length]![b.length]!;
  };
  if (word.length > 64) return undefined;
  let best: string | undefined, bestD = Infinity;
  for (const k of [...known].sort()) { const x = dist(word, k); if (x < bestD) { best = k; bestD = x; } }
  return best !== undefined && bestD <= Math.max(1, Math.floor(word.length / 3)) ? best : undefined;
}

/* Reads a config file. A missing file means defaults; a bad file is an error (fail closed, never fail open).
   A plan envelope is read here, relative to the config file, and folded into plan.actions and plan.expiresAt. */
export function loadConfig(path?: string, opts: { warn?: (line: string) => void } = {}): GateConfig {
  const warn = opts.warn ?? ((line: string) => { process.stderr.write(line); });
  if (!path) { applyPennantsFromConfig(undefined, warn); return parseConfig({}); }
  if (!existsSync(path)) throw new Error(`burgee: config file not found: ${path}`);
  const text = readFileSync(path, "utf8");
  let raw: unknown;
  /* Name the file: a bare JSON.parse message ("Expected property name ...") does not say which file is broken. */
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`burgee: ${path} is not valid JSON: ${(e as Error).message}`); }
  const cfg = parseConfig(raw);
  if (cfg.plan?.envelope !== undefined) {
    const file = envelopeFileOf(path, cfg.plan.envelope);
    const env = loadPlanEnvelope(file);
    const { envelope: _e, ...rest } = cfg.plan;
    cfg.plan = { ...rest, actions: env.actions, ...(env.expires_at ? { expiresAt: env.expires_at } : {}) };
  }
  /* The budget state file is named relative to the settings file; keep it absolute from here on. */
  if (typeof cfg.budget.stateFile === "string") cfg.budget = { ...cfg.budget, stateFile: envelopeFileOf(path, cfg.budget.stateFile) };
  /* Intent token files are named relative to the settings file; keep them absolute from here on. */
  if (cfg.plan?.intentToken) cfg.plan.intentToken = { ...cfg.plan.intentToken, file: envelopeFileOf(path, cfg.plan.intentToken.file), keys: envelopeFileOf(path, cfg.plan.intentToken.keys),
    ...(cfg.plan.intentToken.replayStore ? { replayStore: envelopeFileOf(path, cfg.plan.intentToken.replayStore) } : {}),
    ...(cfg.plan.intentToken.statusList ? { statusList: envelopeFileOf(path, cfg.plan.intentToken.statusList) } : {}) };
  /* Pennant files are named relative to the settings file; keep them absolute, then apply them (or put the base set back
     when this file lists none). A refused pack is a line on stderr, never an error: the gate runs on the base set. */
  if (cfg.pennants) cfg.pennants = { files: cfg.pennants.files.map((f) => envelopeFileOf(path, f)) };
  applyPennantsFromConfig(cfg.pennants?.files, warn);
  return cfg;
}

/* The Pennant files a settings file names and their signature files (absolute), or []. Guarded and pinned like burgee.json. */
export function pennantPaths(configPath: string | undefined): string[] {
  if (!configPath) return [];
  let raw: { pennants?: { files?: unknown } } | null;
  try { raw = JSON.parse(readFileSync(configPath, "utf8")) as typeof raw; } catch { return []; }
  const files = raw?.pennants?.files;
  if (!Array.isArray(files)) return [];
  return files.filter((f): f is string => typeof f === "string" && f.length > 0).flatMap((f) => { const p = envelopeFileOf(configPath, f); return [p, p + ".sig"]; });
}

/* Where a plan envelope named in burgee.json lives: relative to the settings file. */
export const envelopeFileOf = (configPath: string, envelope: string): string => resolve(dirname(configPath), envelope);

/* The envelope file a settings file names, or undefined. The command line tool guards it like burgee.json (tier 3 to change). */
export function planEnvelopePath(configPath: string | undefined): string | undefined {
  if (!configPath || !existsSync(configPath)) return undefined;
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as { plan?: { envelope?: unknown } } | null;
  const e = raw?.plan?.envelope;
  return typeof e === "string" && e.length > 0 ? envelopeFileOf(configPath, e) : undefined;
}

/* The intent token file and its key file a settings file names (absolute), or []. Guarded and pinned like burgee.json. */
export function intentTokenPaths(configPath: string | undefined): string[] {
  if (!configPath || !existsSync(configPath)) return [];
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as { plan?: { intentToken?: { file?: unknown; keys?: unknown } } } | null;
  const t = raw?.plan?.intentToken;
  return [t?.file, t?.keys].filter((p): p is string => typeof p === "string" && p.length > 0).map((p) => envelopeFileOf(configPath, p));
}

/* Where used intent token ids are recorded: plan.intentToken.replayStore when set (already absolute after loadConfig),
   else next to the decision ledger, else undefined (every token is then refused as no_replay_store). Not pinned by the
   self-check, since burgee writes it at start; guarded like burgee.json (with its lock file) so the agent cannot edit it. */
export function replayStorePathOf(c: GateConfig, ledger: { path: string } | undefined): string | undefined {
  const t = c.plan?.intentToken;
  if (!t) return undefined;
  return t.replayStore ?? (ledger ? replayStoreNextTo(ledger.path) : undefined);
}

/* Reads and checks a plan envelope file. A missing or malformed file is an error (fail closed). */
export function loadPlanEnvelope(file: string): PlanEnvelope {
  if (!existsSync(file)) throw new Error(`burgee: plan envelope not found: ${file}`);
  return PlanEnvelopeSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

/* The plan the gate checks, or undefined when none is declared. An envelope must be loaded first (loadConfig does it). */
export function planOf(c: GateConfig): Plan | undefined {
  if (!c.plan) return undefined;
  if (c.plan.envelope !== undefined) throw new Error("burgee: plan.envelope was not loaded; read the settings with loadConfig");
  /* A plan that is only an intent token has no local actions: the token (once verified) is the whole plan. */
  if (c.plan.actions === undefined) return undefined;
  return {
    actions: c.plan.actions ?? [],
    outside: c.plan.outside,
    ...(c.plan.expiresAt ? { expiresAt: Date.parse(c.plan.expiresAt) } : {}),
  };
}

/* Hand back on drift: on when a plan (or an intent token) is declared, unless outside: "note" or enabled: false. */
export function handBackOf(c: GateConfig): HandBackConfig | undefined {
  if (!c.plan) return undefined;
  const on = c.plan.returnToUser?.enabled ?? c.plan.outside !== "note";
  return on ? { maxDrift: c.plan.returnToUser?.maxDrift ?? DEFAULT_MAX_DRIFT } : undefined;
}

/* The intent token settings, or undefined when none is declared. */
export function intentSettingsOf(c: GateConfig): (IntentSettings & { file: string; keys: string; statusListFile?: string }) | undefined {
  const t = c.plan?.intentToken;
  if (!t) return undefined;
  return { file: t.file, keys: t.keys, issuer: t.issuer, audience: t.audience, algorithms: t.algorithms, ...(t.clientId ? { clientId: t.clientId } : {}),
    maxLifetimeSeconds: t.maxLifetimeSeconds, clockToleranceSeconds: t.clockToleranceSeconds, requireCnf: t.requireCnf,
    ...(t.statusList ? { statusListFile: t.statusList, requireStatus: t.requireStatus, statusMaxAgeSeconds: t.statusMaxAgeSeconds } : {}) };
}

/* Budget v2: the budget state file burgee.json names (absolute after loadConfig), or undefined (in memory, the default). */
export const budgetStatePathOf = (c: GateConfig): string | undefined => c.budget.stateFile ?? undefined;

export function budgetOf(c: GateConfig): BudgetConfig {
  return { cap: c.budget.cap, points: { 1: c.budget.points["1"], 2: c.budget.points["2"] }, handBackAt: c.budget.handBackAt };
}

/* The RFC 8707 resource a WAG access token is requested for. */
export function wagResourceOf(c: GateConfig): string | undefined {
  if (!c.wag) return undefined;
  if (c.wag.resource) return c.wag.resource;
  const url = c.approvals?.url ?? c.events?.url;
  return url ? new URL(url).origin : undefined;
}

export function policyOf(c: GateConfig): PolicyConfig {
  return { budget: budgetOf(c), whenNoPerson: c.whenNoPerson, deletesInARow: c.tripwire.deletesInARow, retriesAfterRefusal: c.tripwire.retriesAfterRefusal };
}

/* What the preset leaves in force. strict turns off both ways a step can get less scrutiny. */
export function effectiveOf(c: GateConfig): { routineCommands: readonly string[]; allowAlways: "downgrade" | "pass"; scopes: { paths: readonly string[]; branches: readonly string[]; hosts: readonly string[] } } {
  if (c.preset === "strict") return { routineCommands: [], allowAlways: "downgrade", scopes: { paths: [], branches: [], hosts: [] } };
  return { routineCommands: c.routineCommands, allowAlways: c.allowAlways, scopes: c.scopes };
}

/* Flags that start an agent with its permission questions turned off. Returns the flag it found, or undefined.
   Covers fx (--full-access, --yolo) and the common spellings other agents use (--dangerously-skip-permissions,
   --permission-mode bypassPermissions, --approval-mode yolo, --ask-for-approval never, --sandbox danger-full-access). */
export function skipsPermissions(args: readonly string[]): string | undefined {
  const MODE_FLAG = /^--?(mode|permission-mode|permissions|approval-mode|approval-policy|ask-for-approval|a|sandbox|s)$/;
  const BAD_VALUE = (v: string) => isFullAccessMode(v) || /^never$/i.test(v);
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") break;
    if (/^--?[A-Za-z]/.test(a)) {
      const eq = a.indexOf("=");
      if (eq > 0) { if (MODE_FLAG.test(a.slice(0, eq)) && BAD_VALUE(a.slice(eq + 1))) return a; if (isFullAccessMode(a.slice(0, eq))) return a; continue; }
      if (MODE_FLAG.test(a) && args[i + 1] !== undefined && BAD_VALUE(args[i + 1]!)) return `${a} ${args[i + 1]}`;
      if (/^--/.test(a) && isFullAccessMode(a)) return a;
    }
  }
  return undefined;
}

/* Where the ledger goes, or undefined when it is off. Order: --ledger, then burgee.json "ledger", then on by default
   beside a --trace-file (spans.jsonl -> spans.ledger.jsonl). "ledger": false always wins. */
export function ledgerPathsOf(c: GateConfig, flags: { ledger?: string; traceFile?: string }): { path: string; keyFile: string } | undefined {
  if (c.ledger === false) return undefined;
  const path = flags.ledger ?? c.ledger?.path ?? (flags.traceFile ? flags.traceFile.replace(/(\.jsonl|\.json)?$/, ".ledger.jsonl") : undefined);
  if (!path) return undefined;
  return { path, keyFile: c.ledger?.keyFile ?? path + ".key" };
}

/* #241: where the hooks keep their ledger: beside the gate's, as <name>.hooks.jsonl, with the gate's keys. Only when
   burgee.json sets "ledger" (a hook has no --ledger flag). Relative paths are from burgee.json's folder, because a hook
   runs in whatever folder the session is in. */
export function hookLedgerPathsOf(c: GateConfig, configPath: string | undefined): { path: string; keyFile: string } | undefined {
  if (!c.ledger || !configPath) return undefined;
  const from = dirname(resolve(configPath));
  const main = resolve(from, c.ledger.path);
  return { path: hookLedgerNextTo(main), keyFile: c.ledger.keyFile ? resolve(from, c.ledger.keyFile) : main + ".key" };
}
export const hookLedgerNextTo = (ledger: string): string => ledger.replace(/(\.jsonl)?$/, ".hooks.jsonl");
