/* In-process stand-in for the Workflow SDK runtime ("workflow" and "workflow/api"), for emilia-interop.test.ts.
   The viewer's real approval workflow body (packages/viewer/workflows/approval.ts), its routes, access checks and
   approval store run unchanged; only the durable runtime underneath (start, getRun, createHook, resumeHook, sleep)
   is replaced by this in-memory version. Nothing here reaches a network. */

type HookEntry = { resolve: (payload: unknown) => void };
const hooks = new Map<string, HookEntry>();
type Run = { status: "running" | "completed" | "failed"; done: Promise<unknown>; value?: unknown };
const runs = new Map<string, Run>();
let seq = 0;

export function resetFakeWorkflow(): void {
  hooks.clear();
  runs.clear();
  seq = 0;
}

/* --- "workflow" --- */
export function createHook<T>(opts: { token: string }) {
  if (hooks.has(opts.token)) throw new Error("hook token already in use");
  let resolve!: (p: T) => void;
  const p = new Promise<T>((r) => (resolve = r));
  hooks.set(opts.token, { resolve: resolve as (payload: unknown) => void });
  return {
    token: opts.token,
    then: p.then.bind(p),
    [Symbol.dispose]() {
      hooks.delete(opts.token);
    },
  };
}

/* The 4 h reviewer wait never elapses inside this test; the gate's own approvals.timeoutMs ends an unanswered wait. */
export function sleep(_d: string): Promise<void> {
  return new Promise<void>(() => undefined);
}

/* --- "workflow/api" --- */
export async function start(fn: (...a: any[]) => Promise<unknown>, args: unknown[]): Promise<{ runId: string }> {
  const runId = `wrun_test_${String(++seq).padStart(3, "0")}`;
  const run: Run = { status: "running", done: Promise.resolve() };
  run.done = fn(...args).then(
    (v) => { run.status = "completed"; run.value = v; return v; },
    (e) => { run.status = "failed"; throw e; },
  );
  run.done.catch(() => undefined);
  runs.set(runId, run);
  return { runId };
}

export function getRun(runId: string) {
  const run = runs.get(runId);
  if (!run) throw new Error("run not found");
  return { status: Promise.resolve(run.status), returnValue: run.status === "completed" ? Promise.resolve(run.value) : run.done };
}

export async function resumeHook(token: string, payload: unknown): Promise<void> {
  const h = hooks.get(token);
  if (!h) throw new Error("hook not found");
  h.resolve(payload);
  /* Let the workflow body finish and dispose its hook, as a durable run would before a later resume. */
  await new Promise((r) => setTimeout(r, 0));
}
