import { z } from "zod";
import { guardWithBotId } from "@/lib/bot-guard";
import { internalErrorResponse } from "@/lib/errors";
import { claimLiveRun } from "@/lib/live-guard";
import { recordMetric } from "@/lib/metrics";
import { runSandboxDemo } from "@/lib/sandbox-demo";
import { isAllowedTokenPassModel } from "@/lib/token-pass-models";

export const maxDuration = 300;

const RunRequestSchema = z.strictObject({
  mode: z.enum(["recorded", "sandbox"]).default("recorded"),
  model: z.string().max(64).optional(),
  prompt: z.string().max(600).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const botCheck = await guardWithBotId("/api/sandbox/run");
  if (!botCheck.allowed) {
    return Response.json({ error: botCheck.error }, { status: botCheck.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const parsed = RunRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid sandbox run payload.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  /* Check the model here so a caller mistake gets a fixed 400 before any live run is claimed. */
  if (parsed.data.model && !isAllowedTokenPassModel(parsed.data.model)) {
    return Response.json(
      { error: "Rejected model. Only Token Pass featured models are permitted." },
      { status: 400 },
    );
  }

  if (parsed.data.mode === "sandbox") {
    const live = claimLiveRun("sandbox");
    if (!live.allowed) {
      recordMetric("burgee.sandbox.refused", 1, { reason: live.reason });
      return Response.json(
        {
          error:
            live.reason === "switched_off"
              ? "Live Sandbox runs are switched off. The recorded replay still works."
              : "Today's live Sandbox runs are used up. The recorded replay still works.",
          reason: live.reason,
        },
        { status: live.reason === "switched_off" ? 403 : 429 },
      );
    }
  }

  try {
    const result = await runSandboxDemo(parsed.data);
    return Response.json(result);
  } catch (err) {
    return internalErrorResponse("/api/sandbox/run", err);
  }
}
