/* Shared settings for the property-based tests in this folder (fast-check).
   CI runs a fixed seed and a modest number of runs, so every run tries the same inputs and stays fast.
   For a longer local hunt: BURGEE_FUZZ_RUNS=20000 BURGEE_FUZZ_SEED=<any integer> pnpm --filter @johndfowler/burgee-core test
   A failure prints the seed and the path that reproduces it; pass both back to fc.assert to replay it. */
import * as fc from "fast-check";

const int = (v: string | undefined, d: number) => (v !== undefined && /^-?\d+$/.test(v) ? Number(v) : d);

export const RUNS = int(process.env.BURGEE_FUZZ_RUNS, 200);
export const SEED = int(process.env.BURGEE_FUZZ_SEED, 20261211);

/* Settings for one property. `scale` lets a slow property run fewer cases than a fast one. */
export const params = (scale = 1): fc.Parameters<unknown> => ({ seed: SEED, numRuns: Math.max(1, Math.round(RUNS * scale)), endOnFailure: false });

/* A longer per-test timeout when someone asks for a long local run. */
export const TIMEOUT = Math.max(30_000, RUNS * 50);
