import { resolveTier2Approval } from "@/lib/approval-store";
import { withViewerSpan } from "@/lib/metrics";

export async function POST(request: Request): Promise<Response> {
  return await withViewerSpan("burgee.viewer.approvals.resolve", {}, async () => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    try {
      const res = await resolveTier2Approval(body);
      return Response.json({
        ok: true,
        hookToken: res.record.hookToken,
        status: res.record.status,
        outcome: res.outcome.outcome,
        downgraded: res.outcome.downgraded,
        result: res.outcome,
      });
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Unable to resolve approval." },
        { status: 400 },
      );
    }
  });
}
