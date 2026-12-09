import { getRun } from "workflow/api";
import { createTier2Approval, listTier2Approvals } from "@/lib/approval-store";
import { sendApprovalCardIfConfigured } from "@/lib/chat-bot";
import { withViewerSpan } from "@/lib/metrics";

export async function GET(): Promise<Response> {
  return Response.json({ approvals: listTier2Approvals() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  return await withViewerSpan("burgee.viewer.approvals.create", {}, async (span) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: "Invalid JSON body." }, { status: 400 });
    }

    let created;
    try {
      created = await createTier2Approval(body);
    } catch (err) {
      return Response.json(
        { error: err instanceof Error ? err.message : "Invalid tier-2 approval request." },
        { status: 400 },
      );
    }

    if (created.immediate) {
      return Response.json({
        status: "resolved",
        outcome: created.immediate.outcome,
        immediate: created.immediate,
      });
    }

    const { record, approvalCredential } = created;
    span.setAttribute("burgee.approval.run_id", record.runId);
    span.setAttribute("burgee.approval.credential_source", record.credentialSource);

    await sendApprovalCardIfConfigured(record);

    const url = new URL(request.url);
    if (url.searchParams.get("wait") === "1") {
      try {
        const run = getRun(record.runId);
        const result = (await run.returnValue) as { outcome?: string };
        if (result?.outcome) {
          return Response.json({ ...record, status: "resolved", outcome: result.outcome });
        }
      } catch {
        /* If synchronous long-poll fails or times out, return pending handle so caller checks /api/approvals/[token]. */
      }
    }

    return Response.json(
      {
        status: "pending",
        runId: record.runId,
        hookToken: record.hookToken,
        credentialSource: record.credentialSource,
        approvalCredential,
        statusUrl: `/api/approvals/${encodeURIComponent(record.hookToken)}`,
      },
      { status: 202 },
    );
  });
}
