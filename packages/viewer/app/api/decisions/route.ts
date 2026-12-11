import { ExportedEventSchema } from "@johndfowler/burgee";
import { requireAgent } from "@/lib/access";
import { appendDecisionEvent, listRecentDecisions } from "@/lib/decision-log";
import { withViewerSpan } from "@/lib/metrics";

/* Public: the timeline holds fixed codes and numbers only, never commands, paths, or prompts. */
export async function GET(): Promise<Response> {
  return Response.json(listRecentDecisions(), { headers: { "cache-control": "no-store" } });
}

/* Agent only (the burgee gate's --events-url): add one decision or notice event to the timeline. */
export async function POST(request: Request): Promise<Response> {
  const access = await requireAgent(request);
  if (access.refused) return access.refused;
  return await withViewerSpan("burgee.viewer.decisions.post", {}, async (span) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON payload." }, { status: 400 });
    }

    const parsed = ExportedEventSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: "Payload failed strict zero-content schema validation.", issues: parsed.error.issues },
        { status: 400 },
      );
    }

    span.setAttribute("burgee.event.type", parsed.data.type);
    if (parsed.data.tier) span.setAttribute("burgee.tier", parsed.data.tier);

    const entry = appendDecisionEvent(parsed.data, "gate");
    return Response.json({ ok: true, id: entry.id }, { status: 201 });
  });
}
