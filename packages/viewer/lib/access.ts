import { createHash, timingSafeEqual } from "node:crypto";

/* Two shared secrets guard the approval and event routes. Both are server-side
   environment variables; nothing is generated at runtime.

   - BURGEE_AGENT_TOKEN: held by the burgee gate on the machine that runs the agent.
     It may create an approval request, check its status, and post decision events.
   - BURGEE_REVIEWER_TOKEN: held only by the person who answers approvals.
     It may list open requests and answer them.

   The gate's token can never answer an approval, so an agent that reads the gate's
   environment still cannot approve its own request. Each route fails closed: when its
   secret is unset, shorter than 32 characters, or the two secrets are equal, the route
   answers 503 and does nothing. */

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
