import { getRun } from "workflow/api";
import { getTier2Approval } from "@/lib/approval-store";

export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await context.params;
  const decodedToken = decodeURIComponent(token);
  const record = getTier2Approval(decodedToken);
  if (!record) {
    return Response.json({ error: "Approval token not found." }, { status: 404 });
  }

  if (record.status === "resolved" && record.result) {
    return Response.json({ ...record, outcome: record.result.outcome });
  }

  try {
    if (!record.runId.startsWith("local-")) {
      const run = getRun(record.runId);
      const runStatus = await run.status;
      if (runStatus === "completed") {
        const val = (await run.returnValue) as { outcome?: string };
        return Response.json({ ...record, status: "resolved", outcome: val?.outcome ?? "reject" });
      }
    }
  } catch {
    /* Return cached pending record if workflow introspection is unavailable locally. */
  }

  return Response.json(record, { headers: { "cache-control": "no-store" } });
}
