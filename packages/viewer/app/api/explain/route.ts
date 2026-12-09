import { streamText } from "ai";
import { getVercelOidcToken } from "@vercel/functions/oidc";
import { guardWithBotId } from "@/lib/bot-guard";
import { buildOfflineExplanation, ExplainInputSchema, verifyDeterministicMinimumTier } from "@/lib/explain";
import { claimLiveRun } from "@/lib/live-guard";
import { recordMetric, withViewerSpan } from "@/lib/metrics";
import { DEFAULT_TOKEN_PASS_MODEL, isAllowedTokenPassModel } from "@/lib/token-pass-models";

export async function POST(request: Request): Promise<Response> {
  const botCheck = await guardWithBotId("/api/explain");
  if (!botCheck.allowed) {
    return Response.json({ error: botCheck.error }, { status: botCheck.status });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = ExplainInputSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Rejected: /api/explain accepts fixed decision codes only, never raw commands or paths.", issues: parsed.error.issues },
      { status: 400 },
    );
  }

  const input = parsed.data;
  const model = input.model ?? DEFAULT_TOKEN_PASS_MODEL;
  if (!isAllowedTokenPassModel(model)) {
    return Response.json(
      { error: `Rejected model "${model}". Only Token Pass featured models are permitted.` },
      { status: 400 },
    );
  }

  const deterministicMin = verifyDeterministicMinimumTier(input.signals);
  const effectiveTier = (input.tier >= deterministicMin ? input.tier : deterministicMin) as 1 | 2 | 3;
  const verifiedInput = { ...input, tier: effectiveTier };
  const live = claimLiveRun("explain");
  const gatewayToken = live.allowed
    ? process.env.AI_GATEWAY_API_KEY || (await getVercelOidcToken().catch(() => process.env.VERCEL_OIDC_TOKEN))
    : undefined;

  return await withViewerSpan("burgee.viewer.explain", { "burgee.tier": effectiveTier, "gen_ai.request.model": model }, async () => {
    recordMetric("burgee.explain.request", 1, {
      tier: String(effectiveTier),
      model,
      mode: gatewayToken ? "gateway" : "offline",
    });

    if (!gatewayToken) {
      return new Response(buildOfflineExplanation(verifiedInput), {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8", "x-burgee-explain-mode": "offline" },
      });
    }

    const result = streamText({
      model,
      maxOutputTokens: 280,
      system:
        "You explain deterministic security-gate decisions made by burgee in plain English Markdown. " +
        "The tier has already been fixed by deterministic code and cannot be changed or debated. " +
        "Never ask to run Tier 3 actions. Spell out acronyms clearly.",
      prompt: buildOfflineExplanation(verifiedInput),
    });

    return result.toTextStreamResponse({
      headers: { "x-burgee-explain-mode": "gateway" },
    });
  });
}
