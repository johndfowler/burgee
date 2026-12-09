import { z } from "zod";
import { guardWithBotId } from "@/lib/bot-guard";
import { runSandboxDemo } from "@/lib/sandbox-demo";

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

  try {
    const result = await runSandboxDemo(parsed.data);
    return Response.json(result);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Sandbox execution failed." },
      { status: 400 },
    );
  }
}
