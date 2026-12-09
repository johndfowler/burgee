export type Tier2OutcomeValue = "allow_once" | "allow_always" | "reject" | "cancelled";

/* The viewer never grants a session-wide "allow always". A person's "allow always" becomes
   "allow once", and no answer within the wait time becomes "reject". There is no switch
   that loosens this. */
export function resolveTier2Policy(
  answer: Tier2OutcomeValue | "timeout",
): { outcome: Tier2OutcomeValue; downgraded: boolean } {
  if (answer === "timeout") {
    return { outcome: "reject", downgraded: false };
  }
  if (answer === "allow_always") {
    return { outcome: "allow_once", downgraded: true };
  }
  return { outcome: answer, downgraded: false };
}

export function approvalHookToken(approvalId: string): string {
  return `burgee-approval:${approvalId}`;
}
