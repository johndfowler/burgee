import { getRun, resumeHook, start } from "workflow/api";
import type { ResumeRun, StartRun } from "./approval-store";
import { tier2ApprovalWorkflow } from "@/workflows/approval";

/* The real Workflow SDK calls, kept in one place so tests can pass fakes to the store. */
export const startApprovalRun: StartRun = async (input) => {
  const run = await start(tier2ApprovalWorkflow, [input]);
  return { runId: run.runId };
};

export const resumeApprovalRun: ResumeRun = async (token, payload) => await resumeHook(token, payload);

export async function readApprovalRun(runId: string): Promise<{ status: string; returnValue?: unknown }> {
  const run = getRun(runId);
  const status = await run.status;
  return status === "completed" ? { status, returnValue: await run.returnValue } : { status };
}
