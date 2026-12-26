import { ZodError } from "zod";
import { requireAgent, requireRole } from "@/lib/access";
import { approvalDisplayOn } from "@/lib/approval-display";
import { createTier2Approval, listPendingApprovals, TooManyApprovalsError } from "@/lib/approval-store";
import { withViewerSpan } from "@/lib/metrics";
import { startApprovalRun } from "@/lib/workflow-runtime";

const NO_STORE = { "cache-control": "no-store" };

/* Reviewer only: open requests, with the id needed to answer them. No hook tokens are ever listed. */
export async function GET(request: Request): Promise<Response> {
  const refused = requireRole(request, "reviewer");
  if (refused) return refused;
  return Response.json({ approvals: listPendingApprovals() }, { headers: NO_STORE });
}

/* Agent only (the burgee gate): start a tier 2 approval. Answers 202 with a status URL to poll.
   With a verified WAG access token, the request records which agent asked (from the token, never from the body).
   ADR 0021: a display line in the body is checked for its shape and kept only with BURGEE_APPROVAL_DISPLAY=1. */
export async function POST(request: Request): Promise<Response> {
  const access = await requireAgent(request);
  if (access.refused) return access.refused;
  return await withViewerSpan("burgee.viewer.approvals.create", {}, async (span) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body." }, { status: 400, headers: NO_STORE });
    }
    try {
      const { id, runId } = await createTier2Approval(body, startApprovalRun, access.agent, { display: approvalDisplayOn() });
      span.setAttribute("burgee.approval.run_id", runId);
      return Response.json(
        { status: "pending", id, statusUrl: `/api/approvals/${encodeURIComponent(runId)}` },
        { status: 202, headers: NO_STORE },
      );
    } catch (err) {
      if (err instanceof TooManyApprovalsError) {
        return Response.json({ error: "Too many open approvals. Answer some, or wait for them to time out." }, { status: 429, headers: NO_STORE });
      }
      const invalid = err instanceof ZodError;
      return Response.json(
        { error: invalid ? "Invalid tier 2 approval request." : "Could not start the approval." },
        { status: invalid ? 400 : 503, headers: NO_STORE },
      );
    }
  });
}
