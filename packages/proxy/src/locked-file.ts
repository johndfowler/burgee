/* The two file primitives burgee's small local records share: an exclusive lock file and an atomic replace. Used by the
   intent token replay record (intent-replay.ts) and the budget state file (budget-state.ts).

   Lock: a lock file created with O_CREAT|O_EXCL (fs open "wx", mode 0600) holding the owner's process id. Only one
   process can create it; the others poll for a short while, then fail closed. A lock left by a killed process is never
   broken automatically: a process id can be reused, and on a shared or container-mounted folder another machine's or
   namespace's process id means nothing here, so breaking a lock could let two writers in. The error names the lock
   file so a person can remove it once no burgee is running.

   Atomic replace: the new text is written to a temporary file next to the target (created "wx", mode 0600), flushed
   with fsync, and renamed over the target, so a reader sees the old file or the new one, never half of either. The
   folder is then flushed too where the platform allows it (Linux and macOS; Windows cannot open a folder for fsync, so
   there the rename is durable when the file system makes it so).

   Node.js built-ins only. No network. */
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const LOCK_POLL_MS = 20;
const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
export const errnoOf = (e: unknown): string | undefined => (e as NodeJS.ErrnoException)?.code;

/* Thrown when the lock could not be taken. held: another process holds it (or a killed one left it). */
export class LockError extends Error {
  constructor(message: string, readonly held: boolean) { super(message); }
}

/* Takes the lock file, waiting up to waitMs for another holder to let go. Returns the open descriptor. */
export function takeLock(file: string, waitMs: number): number {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(file, "wx", 0o600);
      /* A full disk can fail the write after the file exists: take it away again, or every later call finds it held. */
      try { writeSync(fd, `${process.pid}\n`); } catch (e) { dropLock(fd, file); throw e; }
      return fd;
    } catch (e) {
      const held = errnoOf(e) === "EEXIST";
      if (!held || Date.now() >= deadline) throw new LockError(held ? `the lock is held (remove ${file} if no burgee is running)` : `could not create the lock (${errnoOf(e) ?? "error"})`, held);
      sleep(LOCK_POLL_MS);
    }
  }
}

export function dropLock(fd: number, file: string): void {
  closeSync(fd);
  try { unlinkSync(file); } catch { /* removed by hand; nothing to undo */ }
}

/* Replaces file with text: temporary file, fsync, rename, then a best-effort fsync of the folder. */
export function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } catch (e) { closeSync(fd); try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
  closeSync(fd);
  try { renameSync(tmp, file); } catch (e) { try { unlinkSync(tmp); } catch { /* already gone */ } throw e; }
  let dir: number | undefined;
  try { dir = openSync(dirname(file), "r"); fsyncSync(dir); } catch { /* the platform cannot flush a folder */ }
  finally { if (dir !== undefined) try { closeSync(dir); } catch { /* nothing to undo */ } }
}
