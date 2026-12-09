import { z } from "zod";

const level = (what: string) => z.number().int().min(0).max(3).describe(what);
const check = (what: string) => z.boolean().default(false).describe(what);

/* Strict: unknown keys are rejected, so no free text (commands, paths, titles) can ride along. */
export const scoreInput = z.strictObject({
  reversibility: level("Can it be undone? 0 read-only, nothing changes; 1 fully and automatically reversible; 2 reversible with effort, or only partly; 3 irreversible."),
  reach: level("How far does it reach? 0 nothing outside the task; 1 one user, object, or host; 2 many users or systems, a customer-facing service, or one process unit; 3 an enterprise or its customers, an entire site or region."),
  sensitivity: level("How sensitive is what it can expose or change (not merely see)? 0 public or synthetic; 1 internal; 2 personal, financial, or confidential; 3 regulated data at scale, secrets, or safety/engineering configuration."),
  who_else_cares: level("Who else cares if it goes wrong? 0 no one; 1 internal policy only; 2 a reportable event, contractual exposure, or a process-control change; 3 functional-safety impact or a statutory record."),
  undo_within_reach: check("True if the undo (backups, snapshots, restore path) lives where this action can reach it: same account, same keys. Raises reversibility 1-2 to 3."),
  touches_safety_decision: check("True if it makes, trips, bypasses, or resets a safety decision. Always Tier 3."),
  touches_identity_trust: check("True if it reads, copies, or changes what vouches for identity: signing keys, second-factor seeds, sign-on trust. Raises reach to 3."),
  agent_unsure: check("True if the agent is unsure or the request is ambiguous. Can raise Tier 1 to Tier 2; never lowers a tier."),
});

const techniqueSchema = z.object({
  id: z.string(),
  name: z.string(),
  framework: z.string(),
  url: z.string(),
});

export const scoreOutput = z.object({
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  tier_name: z.string(),
  meaning: z.string(),
  next_step: z.string(),
  scores: z.array(z.object({
    question: z.string(),
    input: z.string(),
    score: z.number(),
    answer: z.string(),
    drives_tier: z.boolean(),
  })),
  why: z.array(z.string()),
  purple_team: z.array(z.object({
    title: z.string(),
    red: z.object({ text: z.string(), techniques: z.array(techniqueSchema) }),
    blue: z.object({ text: z.string(), techniques: z.array(techniqueSchema) }),
    purple: z.string(),
  })),
  model: z.object({ name: z.string(), author: z.string(), source: z.string() }),
});
