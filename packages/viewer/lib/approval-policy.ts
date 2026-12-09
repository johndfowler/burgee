import type { AllowAlwaysMode } from "@/flags";

export type Tier2OutcomeValue = "allow_once" | "allow_always" | "reject" | "cancelled";

export function resolveTier2Policy(
  answer: Tier2OutcomeValue | "timeout",
  allowAlwaysMode: AllowAlwaysMode,
): { outcome: Tier2OutcomeValue; downgraded: boolean } {
  if (answer === "timeout") {
    return { outcome: "reject", downgraded: false };
  }
  if (answer === "allow_always" && allowAlwaysMode === "downgrade_to_once") {
    return { outcome: "allow_once", downgraded: true };
  }
  return { outcome: answer, downgraded: false };
}
