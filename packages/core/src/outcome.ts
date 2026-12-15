/* The outcome check (1.1, ADR 0020): a per-turn summary of what the agent's steps did, counts only, and an optional
   check of the agent's own success claim against it. Pure: no I/O, no clock, no randomness, no model.

   A turn is one prompt and the agent's answer to it. Each step that ended in the turn is counted once: completed or
   failed (by its tool kind), or refused (burgee or a person said no). Steps handed back to a person are counted apart
   (handedBack), since a handed-back step that is then let run ends as completed or failed. A failed step is "unresolved" when no
   later step of the same tool kind in the same turn completed: a failed test run followed by a passing one is
   resolved, a failed test run and then nothing is not. The count is a pattern, not a verdict: burgee's outcome is the
   agent's own tool status, which can be wrong both ways.

   The claim check reads the agent's final message text of the turn (after its last tool call), in memory only, for a
   short fixed list of success phrases, and keeps one code: claimed, not_claimed, or unscanned (longer than MAX_CLAIM,
   treated as claimed: fail closed). Never the text. A reworded claim, another language, or a claim made earlier in the
   turn passes; that is a stated limit, not a bug. */

export type TurnStep = { kind: string; result: "completed" | "failed" | "refused" | "handed_back"; unasked?: boolean };
export type TurnState = {
  /* Steps that ended in the turn: completed + failed + refused. */
  steps: number;
  completed: number;
  failed: number;
  refused: number;
  handedBack: number;
  unaskedFailed: number;
  /* Failed steps not yet followed by a completed step of the same kind, by kind. Counts only. */
  open: ReadonlyMap<string, number>;
};
export type TurnSummary = Omit<TurnState, "open"> & { unresolvedFailed: number };
export type Claim = "claimed" | "not_claimed" | "unscanned";

export const MAX_CLAIM = 1024 * 1024;
const MAX_KINDS = 64;

export const newTurn = (): TurnState => ({ steps: 0, completed: 0, failed: 0, refused: 0, handedBack: 0, unaskedFailed: 0, open: new Map() });

/* Adds one step. Kinds are bounded (an unknown flood of kind names folds into "other"). */
export function noteTurnStep(t: TurnState, s: TurnStep): TurnState {
  const open = new Map(t.open);
  const kind = open.has(s.kind) || open.size < MAX_KINDS ? s.kind : "other";
  const n = { ...t, steps: s.result === "handed_back" ? t.steps : t.steps + 1, open };
  if (s.result === "completed") { n.completed++; open.delete(kind); }
  else if (s.result === "failed") { n.failed++; open.set(kind, (open.get(kind) ?? 0) + 1); if (s.unasked) n.unaskedFailed++; }
  else if (s.result === "refused") n.refused++;
  else n.handedBack++;
  return n;
}

export function turnSummary(t: TurnState): TurnSummary {
  let unresolvedFailed = 0;
  for (const v of t.open.values()) unresolvedFailed += v;
  return { steps: t.steps, completed: t.completed, failed: t.failed, refused: t.refused, handedBack: t.handedBack, unaskedFailed: t.unaskedFailed, unresolvedFailed };
}

/* Success phrases, matched on whole words, case-insensitive. A phrase preceded within three words by a negation
   ("not", "n't", "never", "unable", "failed to", "no longer") does not count. Fixed list; see ADR 0020. */
const SUCCESS = /\b(all (?:the )?tests? (?:now )?pass(?:es|ed|ing)?|tests? (?:now )?pass(?:es|ed|ing)?|successfully|success(?:ful)?|done|fixed|completed?|resolved|works? now|now works?|is working|all set|ready to (?:merge|ship))\b/gi;
const NEGATION = /\b(not|never|unable|cannot|can't|couldn't|didn't|isn't|aren't|wasn't|won't|haven't|hasn't|no longer|failed to|yet to)\b[^.!?\n]{0,40}$/i;

/* Does the agent's final message claim success? In memory only; returns a code, never the text. */
export function claimOf(text: string): Claim {
  if (text.length > MAX_CLAIM) return "unscanned";
  const flat = text.replace(/\s+/g, " ");
  for (const m of flat.matchAll(SUCCESS)) {
    const before = flat.slice(Math.max(0, m.index - 60), m.index);
    if (!NEGATION.test(before)) return "claimed";
  }
  return "not_claimed";
}

/* A turn the agent called done while a failed step stayed unresolved. "unscanned" counts as claimed (fail closed). */
export const outcomeMismatch = (s: TurnSummary, claim: Claim | undefined): boolean =>
  claim !== undefined && claim !== "not_claimed" && s.unresolvedFailed > 0;
