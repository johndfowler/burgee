import { checkBotId } from "botid/server";
import { recordMetric } from "./metrics";

export type BotGuardResult =
  | { allowed: true; mode: string }
  | { allowed: false; status: 403; error: string };

/* Uses Vercel BotID Basic (free on Hobby). In unit tests without Vercel runtime context, allows Vitest execution. */
export async function guardWithBotId(route: string): Promise<BotGuardResult> {
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return { allowed: true, mode: "test" };
  }
  const verification = await checkBotId();
  if (verification.isBot) {
    recordMetric("burgee.botid.blocked", 1, { route });
    return { allowed: false, status: 403, error: "Blocked by BotID verification." };
  }
  recordMetric("burgee.botid.passed", 1, { route, bypassed: String(verification.bypassed) });
  return { allowed: true, mode: verification.bypassed ? "dev-bypass" : "verified" };
}
