import { waitUntil } from "@vercel/functions";
import { ExportedEventSchema } from "@johndfowler/burgee";
import {
  appendDecisionEvent,
  listRecentDecisions,
  publishDecisionEvent,
} from "@/lib/decision-queue";
import { withViewerSpan } from "@/lib/metrics";

export async function GET(): Promise<Response> {
  const data = listRecentDecisions();
  return Response.json(data, {
    headers: { "cache-control": "no-store" },
  });
}

export async function POST(request: Request): Promise<Response> {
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

    const immediate = appendDecisionEvent(parsed.data, "manual");
    waitUntil(publishDecisionEvent(parsed.data));

    return Response.json(
      { ok: true, id: immediate.id, topic: "burgee-decisions", event: immediate.event },
      { status: 202 },
    );
  });
}
