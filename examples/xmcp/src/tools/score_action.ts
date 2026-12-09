import { type InferSchema, type ToolMetadata } from "xmcp";
import { score } from "@johndfowler/burgee-core";
import { scoreInput } from "../lib/schemas";

export const schema = scoreInput;

export const metadata: ToolMetadata = {
  name: "score_action",
  description:
    "Score one agent action (a verb on a target) with John D. Fowler's blast-radius model and return its tier: 1 runs freely, 2 needs a human, 3 never runs. " +
    "Answer four 0-3 questions about the worst plausible day plus three yes/no checks; the highest score sets the tier (no averaging, no likelihood). " +
    "Call it before granting an agent a permission or before an unattended action, and act on the tier. Read-only, deterministic, no side effects; nothing is stored. " +
    "Returns the tier, what it means, the next step, and a purple-team read (red/blue/drill) tagged to MITRE ATT&CK and ATLAS.",
  annotations: {
    title: "Score Agent Action",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
  },
};

export default function scoreAction(input: InferSchema<typeof schema>) {
  const validated = scoreInput.parse(input);
  const out = score(validated);
  const ids = [...new Set(out.purple_team.flatMap((b) => [...b.red.techniques, ...b.blue.techniques].map((t) => t.id)))];
  return {
    structuredContent: out,
    content: [
      {
        type: "text" as const,
        text: `Tier ${out.tier}: ${out.tier_name}. ${out.meaning}\nNext step: ${out.next_step}\nPurple-team reads: ${out.purple_team.map((b) => b.title).join("; ")}. Techniques: ${ids.join(", ")}.\nFull result in structuredContent. Model: ${out.model.source}`,
      },
    ],
  };
}
