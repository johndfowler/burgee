import { type ToolMetadata } from "xmcp";
import { AUTHOR, FACTORS, RULES, SOURCE_URL, TIERS } from "@johndfowler/burgee-core";
import { explainInput } from "../lib/schemas";

export const schema = explainInput;

export const metadata: ToolMetadata = {
  name: "explain_tiers",
  description:
    "Explain John D. Fowler's blast-radius model: the four 0-3 questions with their anchors, the three last checks, the rules, and the three tiers. " +
    "Call it once to learn how to answer score_action. Read-only, takes no input.",
  annotations: {
    title: "Explain Blast-Radius Tiers",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
};

export default function explainTiers() {
  return {
    model: { name: "Blast-radius model", author: AUTHOR, source: SOURCE_URL },
    questions: FACTORS.map((f) => ({
      input: f.input,
      question: f.label,
      anchors: f.words.map((w, i) => ({ score: i, means: w })),
    })),
    checks: [
      { input: "undo_within_reach", means: "The undo lives where this action can reach it (same account, same keys). Reversibility 1-2 scores as 3." },
      { input: "touches_safety_decision", means: "It makes, trips, bypasses, or resets a safety decision. Always Tier 3." },
      { input: "touches_identity_trust", means: "It reads, copies, or changes what vouches for identity (signing keys, second-factor seeds, sign-on trust). Scores 3 on reach." },
      { input: "agent_unsure", means: "The agent is unsure, or the request is ambiguous. Raises Tier 1 to Tier 2; never lowers a tier." },
    ],
    rules: RULES,
    tiers: ([1, 2, 3] as const).map((n) => ({
      tier: n,
      name: TIERS[n].name,
      means: TIERS[n].means,
      next_step: TIERS[n].next,
    })),
  };
}
