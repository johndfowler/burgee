import { z } from "zod";
import { FACTS, score, TIERS, type Answers, type Signal } from "@johndfowler/burgee-core";

const SafeCode = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

/* Strictly rejects raw commands, file paths, or free-form prompt text. Models may only
   explain a decision AFTER deterministic code has fixed the tier and signals. */
export const ExplainInputSchema = z.strictObject({
  tool: SafeCode,
  kind: SafeCode,
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  decision: z.enum(["allow", "forward", "deny"]),
  reason: SafeCode,
  signals: z.array(SafeCode).max(32),
  cost: z.number().int().min(0),
  spent: z.number().int().min(0),
  cap: z.number().int().min(0),
  /* A model id has a slash ("zai/glm-5.3-flash"). The route then allows only the listed ones. */
  model: z.string().regex(/^[A-Za-z0-9_.:/-]{1,64}$/).optional(),
});

export type ExplainInput = z.infer<typeof ExplainInputSchema>;

export function verifyDeterministicMinimumTier(signals: readonly string[]): 1 | 2 | 3 {
  let highest: 1 | 2 | 3 = 1;
  for (const sig of signals) {
    if (!Object.hasOwn(FACTS, sig)) continue;
    const rule = FACTS[sig as Signal];
    const answers: Answers = {
      reversibility: rule.scores.reversibility ?? 0,
      reach: rule.scores.reach ?? 0,
      sensitivity: rule.scores.sensitivity ?? 0,
      who_else_cares: rule.scores.who_else_cares ?? 0,
      undo_within_reach: rule.checks?.undo_within_reach ?? false,
      touches_safety_decision: false,
      touches_identity_trust: rule.checks?.touches_identity_trust ?? false,
      agent_unsure: rule.checks?.agent_unsure ?? false,
    };
    const t = score(answers).tier;
    if (t > highest) highest = t;
  }
  return highest;
}

export function buildOfflineExplanation(input: ExplainInput): string {
  const tierInfo = TIERS[input.tier];
  const signalList = input.signals.length > 0
    ? input.signals
        .map((s) => {
          const fact = Object.hasOwn(FACTS, s) ? FACTS[s as Signal] : undefined;
          return fact ? `- \`${s}\`: ${fact.means}` : `- \`${s}\``;
        })
        .join("\n")
    : "- No elevated risk signals recorded.";
  return [
    `### Decision Summary: Tier ${input.tier} (${tierInfo.name})`,
    "",
    `**Action**: \`${input.tool}\` (Agent Client Protocol kind \`${input.kind}\`) -> **${input.decision}** (reason: \`${input.reason}\`).`,
    "",
    `**Authority budget**: ${input.spent}/${input.cap} points used (this action cost ${input.cost}).`,
    "",
    "**Matched deterministic signals**:",
    signalList,
    "",
    `**Rule**: ${tierInfo.means} ${tierInfo.next}. No AI model participated in choosing or lowering this tier.`,
  ].join("\n");
}
