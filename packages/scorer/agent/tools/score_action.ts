import { defineTool } from "eve/tools";
import { score } from "../lib/scorer.js";
import { scoreInput, scoreOutput } from "../lib/schemas.js";
import { trace } from "@opentelemetry/api";
import { labelMcpSpan, recordScore } from "../lib/mcp-otel.js";

export default defineTool({
  description:
    "Score one agent action (a verb on a target) with John D. Fowler's blast-radius model and return its tier: 1 runs freely, 2 needs a human, 3 never runs. " +
    "Answer four 0-3 questions about the worst plausible day plus three yes/no checks; the highest score sets the tier (no averaging, no likelihood). " +
    "Call it before granting an agent a permission or before an unattended action, and act on the tier. Read-only, deterministic, no side effects; nothing is stored. " +
    "Returns the tier, what it means, the next step, and a purple-team read (red/blue/drill) tagged to MITRE ATT&CK and ATLAS.",
  inputSchema: scoreInput,
  outputSchema: scoreOutput,
  label: false,
  execute(input) {
    labelMcpSpan("tools/call", "score_action");
    const out = score(input);
    recordScore(trace.getActiveSpan(), out);
    return out;
  },
  toModelOutput(out) {
    const ids = [...new Set(out.purple_team.flatMap((b) => [...b.red.techniques, ...b.blue.techniques].map((t) => t.id)))];
    return {
      type: "text",
      value: `Tier ${out.tier}: ${out.tier_name}. ${out.meaning}\nNext step: ${out.next_step}\nPurple-team reads: ${out.purple_team.map((b) => b.title).join("; ")}. Techniques: ${ids.join(", ")}.\nFull result in structuredContent. Model: ${out.model.source}`,
    };
  },
});
