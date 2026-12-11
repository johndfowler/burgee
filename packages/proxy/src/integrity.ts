/* Self-check: burgee pins the SHA-256 of its own files when it starts (its settings file, the plan envelope it names, and
   the program files it runs from) and checks them again before each decision. When one changed, went missing, or can
   no longer be read, the gate fails closed: it refuses every action from then on, until it is restarted.

   Cheap by design: each check is one stat per file. A file is hashed again only when its stat changed (device, inode,
   size, modification or status-change time), or when it was written so close to the pin that a later write could leave
   the same times behind (the "racily clean" case git also handles); those files are hashed on every check.

   What this is: detection, then refusal. It does not stop the change. The agent runs as the same operating-system user as
   burgee by default, and that user can change burgee's files, or replace the program before it starts, and nothing in
   burgee can prevent that. Run burgee's files under another user (docs/separate-user.md) so the agent's user cannot write
   them at all. Third-party packages burgee loads, Node.js itself, and the agent's own settings are not pinned.

   I/O lives here, in the proxy package; the scoring core stays pure. */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync, type BigIntStats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/* What a pinned file is to burgee. Only this role ever leaves the check (in notes and the ledger), never a path. */
export type PinRole = "config" | "program";
export type PinnedFile = { path: string; role: PinRole };

/* The first change found. Closed set: a role, what happened, and hashes (no paths, no contents). */
export type SelfChange = {
  role: PinRole;
  problem: "changed" | "missing" | "unreadable";
  /* SHA-256 of the file when burgee started. */
  pinned: string;
  /* SHA-256 now, when the file could still be read. */
  found?: string;
};

export type SelfCheck = {
  /* undefined while every pinned file matches. Once a change is found the answer never goes back to undefined. */
  check(): SelfChange | undefined;
  /* SHA-256 over every pinned file's role and hash, in a fixed order: one value naming this exact setup. */
  digest: string;
  /* How many files are pinned, by role. */
  counts: Record<PinRole, number>;
};

type Entry = PinnedFile & { hash: string; stat: string; racy: boolean };

const RACY_NS = 2_000_000_000n; /* 2 s: file systems with coarse timestamps (and clock skew) get the benefit of the doubt */

const sha256File = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const statKey = (s: BigIntStats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;

/* Pins the files now. Throws when a file cannot be read: burgee does not start with a setup it cannot pin. */
export function pinSelf(files: readonly PinnedFile[]): SelfCheck {
  const seen = new Set<string>();
  const entries: Entry[] = [];
  for (const f of files) {
    const path = resolve(f.path);
    if (seen.has(path)) continue;
    seen.add(path);
    const before = statSync(path, { bigint: true });
    const hash = sha256File(path);
    const pinnedAt = BigInt(Date.now()) * 1_000_000n;
    const newest = before.mtimeNs > before.ctimeNs ? before.mtimeNs : before.ctimeNs;
    entries.push({ path, role: f.role, hash, stat: statKey(before), racy: newest + RACY_NS >= pinnedAt });
  }
  /* Fixed order (role, then hash) so the digest does not depend on where the files live. */
  const digest = createHash("sha256").update(entries.map((e) => `${e.role} ${e.hash}`).sort().join("\n")).digest("hex");
  const counts: Record<PinRole, number> = { config: 0, program: 0 };
  for (const e of entries) counts[e.role]++;
  let tripped: SelfChange | undefined;
  return {
    digest,
    counts,
    check() {
      if (tripped) return tripped;
      for (const e of entries) {
        let s: BigIntStats;
        try { s = statSync(e.path, { bigint: true }); } catch (err) {
          tripped = { role: e.role, problem: (err as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unreadable", pinned: e.hash };
          return tripped;
        }
        const key = statKey(s);
        if (key === e.stat && !e.racy) continue;
        let now: string;
        try { now = sha256File(e.path); } catch {
          tripped = { role: e.role, problem: "unreadable", pinned: e.hash };
          return tripped;
        }
        if (now !== e.hash) { tripped = { role: e.role, problem: "changed", pinned: e.hash, found: now }; return tripped; }
        e.stat = key; /* same bytes, new times (a touch): keep watching from the new stat */
      }
      return undefined;
    },
  };
}

/* Every .js file under a folder, and the package.json beside it (it decides how Node loads them), sorted. */
export function programFilesIn(distDir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && /\.(m|c)?js$/.test(ent.name)) out.push(p);
    }
  };
  walk(distDir);
  const pkg = join(dirname(distDir), "package.json");
  try { statSync(pkg); out.push(pkg); } catch { /* none: nothing to add */ }
  return out.sort();
}

/* The program files of the running burgee: the gate package's dist folder (where this file is) and the scoring core's.
   Resolved from where the code actually loads, so an installed copy pins the installed files. */
export function ownProgramFiles(): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const files = programFilesIn(here);
  try {
    const coreEntry = fileURLToPath(import.meta.resolve("@johndfowler/burgee-core"));
    for (const f of programFilesIn(dirname(coreEntry))) if (!files.includes(f)) files.push(f);
  } catch { /* the core is bundled or not resolvable: the gate's own files are still pinned */ }
  return files.sort();
}

/* The one line burgee prints when the check trips. Plain words, a role, never a path. */
export function formatSelfChange(c: SelfChange): string {
  const what = c.role === "config" ? "its settings file" : "one of its program files";
  const how = c.problem === "changed" ? "changed" : c.problem === "missing" ? "was removed" : "can no longer be read";
  return `burgee: STOPPED: ${what} ${how} since it started. Every action is refused until restart.`;
}
