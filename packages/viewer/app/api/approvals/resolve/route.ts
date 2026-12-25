import { requireRole, reviewerLabel } from "@/lib/access";
import { APPROVAL_NOT_FOUND, ApprovalNotFoundError, resolveTier2Approval } from "@/lib/approval-store";
import { withViewerSpan } from "@/lib/metrics";
import { resumeApprovalRun } from "@/lib/workflow-runtime";

const NO_STORE = { "cache-control": "no-store" };

/* Reviewer only: answer an open approval by its id. The answer carries the label of the reviewer credential that was
   just checked (#242), set here on the server, never from the body. */
export async function POST(request: Request): Promise<Response> {
  const refused = requireRole(request, "reviewer");
  if (refused) return refused;
  return await withViewerSpan("burgee.viewer.approvals.resolve", {}, async () => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE });
    }
    try {
      const res = await resolveTier2Approval(body, resumeApprovalRun, reviewerLabel());
      return Response.json({ ok: true, ...res }, { headers: NO_STORE });
    } catch (err) {
      if (err instanceof ApprovalNotFoundError) {
        return Response.json({ error: APPROVAL_NOT_FOUND }, { status: 404, headers: NO_STORE });
      }
      return Response.json({ error: "Invalid answer." }, { status: 400, headers: NO_STORE });
    }
  });
}
