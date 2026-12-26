import { createHash, timingSafeEqual } from "node:crypto";
import type { JWTVerifyGetKey } from "jose";
import { verifyAgentAccessToken, wagConfig, type VerifiedAgent } from "./wag";

/* Two shared secrets guard the approval and event routes. Both are server-side
   environment variables; nothing is generated at runtime.

   - BURGEE_AGENT_TOKEN: held by the burgee gate on the machine that runs the agent.
     It may create an approval request, check its status, and post decision events.
   - BURGEE_REVIEWER_TOKEN: held only by the person who answers approvals.
     It may list open requests and answer them.

   The gate's token can never answer an approval, so an agent that reads the gate's
   environment still cannot approve its own request. Each route fails closed: when its
   secret is unset, shorter than 32 characters, or the two secrets are equal, the route
   answers 503 and does nothing.

   Optional WAG mode (lib/wag.ts): the agent routes also accept a short-lived OAuth access token from one configured
   authorization server, obtained by the gate with a Workload Authorization Grant. The reviewer routes never do:
   answering an approval still needs BURGEE_REVIEWER_TOKEN. */

export type AccessRole = "agent" | "reviewer";

const ENV_NAME: Record<AccessRole, string> = {
  agent: "BURGEE_AGENT_TOKEN",
  reviewer: "BURGEE_REVIEWER_TOKEN",
};

export const MIN_SECRET_LENGTH = 32;

type Env = Record<string, string | undefined>;

function usable(value: string | undefined): value is string {
  return typeof value === "string" && value.length >= MIN_SECRET_LENGTH;
}

/* Returns the configured secret for a role, or undefined when the route must stay closed. */
export function configuredSecret(role: AccessRole, env: Env = process.env): string | undefined {
  const agent = env[ENV_NAME.agent];
  const reviewer = env[ENV_NAME.reviewer];
  const mine = role === "agent" ? agent : reviewer;
  if (!usable(mine)) return undefined;
  /* Equal secrets would let the agent side answer its own approvals. */
  if (usable(agent) && usable(reviewer) && agent === reviewer) return undefined;
  return mine;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function bearer(request: Request): string | undefined {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match?.[1];
}

/* Returns a Response to send back when access is refused, or undefined when the caller may proceed. */
export function requireRole(request: Request, role: AccessRole, env: Env = process.env): Response | undefined {
  const secret = configuredSecret(role, env);
  if (!secret) {
    return Response.json(
      { error: `This route is turned off. Set ${ENV_NAME[role]} (at least ${MIN_SECRET_LENGTH} characters, different from the other token) to turn it on.` },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  const given = bearer(request);
  if (!given || !timingSafeEqual(digest(given), digest(secret))) {
    return Response.json(
      { error: "Missing or wrong bearer token." },
      { status: 401, headers: { "cache-control": "no-store", "www-authenticate": "Bearer" } },
    );
  }
  return undefined;
}

/* #242: the reviewer label the gate records with an answer: the first 16 hex characters of a SHA-256 over the reviewer
   credential that was checked, never a name and never the token. The viewer has one reviewer credential today (the
   shared BURGEE_REVIEWER_TOKEN), so the label names that credential, not a person: everyone who holds the token gets the
   same label, and rotating the token changes it. The domain prefix keeps it apart from any other hash of the token. The
   label reaches the agent side (the status route), so the token's 32-character minimum is what keeps it from being
   guessed back. Undefined when the reviewer routes are off. */
export function reviewerLabel(env: Env = process.env): string | undefined {
  const secret = configuredSecret("reviewer", env);
  if (!secret) return undefined;
  return createHash("sha256").update(`burgee reviewer v1\0${secret}`, "utf8").digest("hex").slice(0, 16);
}

export type AgentAccess = { refused: Response; agent?: undefined } | { refused?: undefined; agent?: VerifiedAgent };

/* The agent routes. Accepts the static BURGEE_AGENT_TOKEN (unless BURGEE_WAG_ONLY=1), or, when WAG is configured,
   a verified access token. Any other bearer is a 401: a failed verify never falls back to allow. */
export async function requireAgent(request: Request, env: Env = process.env, keys?: JWTVerifyGetKey): Promise<AgentAccess> {
  const wag = wagConfig(env);
  /* Read from the setting itself: with a mistake in another BURGEE_WAG_* value there is no wag, and the static token must
     stay off all the same. */
  const secret = env.BURGEE_WAG_ONLY === "1" ? undefined : configuredSecret("agent", env);
  /* Equal static secrets keep every agent route closed, WAG or not. */
  const sameSecrets = usable(env[ENV_NAME.agent]) && env[ENV_NAME.agent] === env[ENV_NAME.reviewer];
  if ((!secret && !wag) || sameSecrets) {
    return {
      refused: Response.json(
        { error: `This route is turned off. Set ${ENV_NAME.agent} (at least ${MIN_SECRET_LENGTH} characters, different from the other token), or the BURGEE_WAG_* settings, to turn it on.` },
        { status: 503, headers: { "cache-control": "no-store" } },
      ),
    };
  }
  const unauthorized = (): AgentAccess => ({
    refused: Response.json(
      { error: "Missing or wrong bearer token." },
      { status: 401, headers: { "cache-control": "no-store", "www-authenticate": "Bearer" } },
    ),
  });
  const given = bearer(request);
  if (!given) return unauthorized();
  if (secret && timingSafeEqual(digest(given), digest(secret))) return {};
  if (!wag) return unauthorized();
  const agent = await verifyAgentAccessToken(given, wag, keys);
  return agent ? { agent } : unauthorized();
}
