/* Spend guard for the two routes that can cost money: a live Vercel Sandbox run (compute plus model
   tokens) and a streamed model explanation (model tokens).

   1. Off switch (the hard stop). Live work runs only when its environment variable is exactly "on":
        BURGEE_LIVE_SANDBOX=on   allows /api/sandbox/run with mode "sandbox"
        BURGEE_LIVE_EXPLAIN=on   allows /api/explain to call a model
      Unset, misspelled, or anything else means off. Recorded replay and the offline explanation always work.
   2. Daily cap (a soft backstop). Each server instance counts live calls per UTC day and refuses past the cap:
        BURGEE_LIVE_SANDBOX_DAILY_CAP (default 5)
        BURGEE_LIVE_EXPLAIN_DAILY_CAP (default 50)
      The count lives in memory, so it resets on a cold start and is per instance. It limits a burst; the
      off switch is the guarantee. A cap of 0 also means off. */

export type LiveKind = "sandbox" | "explain";

const SWITCH: Record<LiveKind, string> = {
  sandbox: "BURGEE_LIVE_SANDBOX",
  explain: "BURGEE_LIVE_EXPLAIN",
};
const CAP: Record<LiveKind, string> = {
  sandbox: "BURGEE_LIVE_SANDBOX_DAILY_CAP",
  explain: "BURGEE_LIVE_EXPLAIN_DAILY_CAP",
};
const DEFAULT_CAP: Record<LiveKind, number> = { sandbox: 5, explain: 50 };

const counts = new Map<string, number>();

export type LiveDecision =
  | { allowed: true; used: number; cap: number }
  | { allowed: false; reason: "switched_off" | "daily_cap_reached"; used: number; cap: number };

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function liveCap(kind: LiveKind, env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env[CAP[kind]];
  if (raw === undefined || raw.trim() === "") return DEFAULT_CAP[kind];
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 0; // a bad value fails closed
}

/* Checks the switch and the cap, and counts the call when it is allowed. */
export function claimLiveRun(
  kind: LiveKind,
  env: Readonly<Record<string, string | undefined>> = process.env,
  now: Date = new Date(),
): LiveDecision {
  const cap = liveCap(kind, env);
  const key = `${kind}:${utcDay(now)}`;
  const used = counts.get(key) ?? 0;
  if (env[SWITCH[kind]] !== "on" || cap === 0) {
    return { allowed: false, reason: "switched_off", used, cap };
  }
  if (used >= cap) {
    return { allowed: false, reason: "daily_cap_reached", used, cap };
  }
  counts.set(key, used + 1);
  return { allowed: true, used: used + 1, cap };
}

export function resetLiveCountsForTests(): void {
  counts.clear();
}
