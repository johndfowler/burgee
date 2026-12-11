import { requireAgent } from "@/lib/access";
import { approvalStatusFromRun, RunIdSchema } from "@/lib/approval-store";
import { readApprovalRun } from "@/lib/workflow-runtime";

const NO_STORE = { "cache-control": "no-store" };

/* Agent only: is this approval still waiting, and if not, what was the answer? Read from the
   durable Workflow run, so it works from any server instance. */
export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<Response> {
  const access = await requireAgent(request);
  if (access.refused) return access.refused;
  const { runId } = await context.params;
  const parsed = RunIdSchema.safeParse(decodeURIComponent(runId));
  if (!parsed.success) {
    return Response.json({ error: "Invalid run id." }, { status: 400, headers: NO_STORE });
  }
  try {
    const run = await readApprovalRun(parsed.data);
    return Response.json(approvalStatusFromRun(run.status, run.returnValue), { headers: NO_STORE });
  } catch {
    return Response.json({ error: "Approval not found." }, { status: 404, headers: NO_STORE });
  }
}
