/* Optional Workload Authorization Grant (WAG) client for the gate. Off unless burgee.json has a "wag" block.

   WAG is draft-carleton-workload-authz-grant-02, an IETF individual draft (Informational, not a standard). The
   platform's Workload Identity Provider signs a short-lived JWT (typ "oauth-wag+jwt", Section 5.1) naming one agent
   in "sub" (an opaque Agent Identifier that is never reassigned, Section 4). The gate presents it at an OAuth token
   endpoint as an RFC 7523 jwt-bearer grant with an RFC 8707 "resource" (Section 5) and gets back a short-lived access
   token; the draft says the authorization server MUST NOT issue a refresh token for this grant (Section 5).
   The gate then sends that access token, instead of BURGEE_AGENT_TOKEN, to the approval and event routes.

   What the gate does NOT do: verify the grant. Only the authorization server can (it holds the trust registration).
   The gate decodes the grant with jose (no verification) for two local uses only: a sanity check before sending it
   (typ, iss, sub, exp), and the agent identity that keys the session budget and names the agent in the local approval
   prompt. A forged grant gains nothing here: the authorization server refuses it, so no access token, so every remote
   approval is "reject". The viewer shows reviewers only the identity from the verified access token.

   Fail closed everywhere: no grant, a malformed grant, an expired grant, a failed exchange, or a response without an
   access token all mean no token, and the approval handler answers "reject". It never falls back to the static token. */
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeJwt, decodeProtectedHeader } from "jose";

/* The JOSE typ a WAG carries (draft-carleton-workload-authz-grant-02, Section 5.1). */
export const WAG_TYP = "oauth-wag+jwt";
/* RFC 7523 grant type. */
export const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
/* Default environment variable the platform puts the grant in. burgee removes it from the agent's environment. */
export const WAG_ASSERTION_ENV = "BURGEE_WAG_ASSERTION";
/* Optional salt for the hashed agent id in telemetry. Unset: a random salt per burgee process. */
export const TELEMETRY_SALT_ENV = "BURGEE_TELEMETRY_SALT";

export type WagSettings = {
  tokenEndpoint: string;
  /* RFC 8707 resource: the approval server this token is for. */
  resource: string;
  assertionEnv: string;
  assertionFile?: string;
  scope?: string;
  timeoutMs: number;
};

/* Who the grant names. Read without verification; local use only (budget key, local prompt, hashed telemetry). */
export type AgentIdentity = {
  /* issuer + NUL + sub: the draft keys an agent on both, never on sub alone (Section 4). Never leaves the machine. */
  key: string;
  /* sub, cleaned to a short safe label, for the local approval prompt. */
  label: string;
  /* First 16 hex characters of SHA-256(salt, key). The only form of the agent id in telemetry and events. */
  hash: string;
};

type Env = Record<string, string | undefined>;

export type WagDeps = {
  env?: Env;
  fetchImpl?: typeof fetch;
  readFile?: (path: string) => string;
  /* Seconds since the epoch. */
  now?: () => number;
  salt?: string;
};

const LABEL = /[^A-Za-z0-9_.:/-]/g;
export const agentLabel = (sub: string): string => {
  const cleaned = sub.replace(LABEL, "_").slice(0, 64);
  return cleaned.length ? cleaned : "agent";
};

export function hashAgent(key: string, salt: string): string {
  return createHash("sha256").update(salt, "utf8").update("\u0000", "utf8").update(key, "utf8").digest("hex").slice(0, 16);
}

/* A decoded grant that passed the local sanity check, or undefined. */
export function readGrant(assertion: string | undefined, nowSec: number): { iss: string; sub: string; exp: number } | undefined {
  if (!assertion) return undefined;
  try {
    const header = decodeProtectedHeader(assertion);
    const typ = typeof header.typ === "string" ? header.typ.toLowerCase().replace(/^application\//, "") : "";
    if (typ !== WAG_TYP) return undefined;
    if (typeof header.alg !== "string" || header.alg.toLowerCase() === "none") return undefined;
    const claims = decodeJwt(assertion);
    if (typeof claims.iss !== "string" || !claims.iss.startsWith("https://")) return undefined;
    if (typeof claims.sub !== "string" || claims.sub.length === 0) return undefined;
    if (typeof claims.exp !== "number" || claims.exp <= nowSec) return undefined;
    return { iss: claims.iss, sub: claims.sub, exp: claims.exp };
  } catch {
    return undefined;
  }
}

export type WagClient = {
  /* The agent the current grant names, or undefined when there is no usable grant. */
  agent(): AgentIdentity | undefined;
  /* A current access token, exchanging the grant when needed. undefined means: refuse (no fallback). */
  accessToken(): Promise<string | undefined>;
};

const SKEW_SEC = 10;

export function wagClient(settings: WagSettings, deps: WagDeps = {}): WagClient {
  const env = deps.env ?? process.env;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const readFile = deps.readFile ?? ((p: string) => readFileSync(p, "utf8"));
  const now = deps.now ?? (() => Math.floor(Date.now() / 1000));
  const salt = deps.salt ?? env[TELEMETRY_SALT_ENV] ?? randomBytes(16).toString("hex");
  let cached: { token: string; until: number; grant: string } | undefined;

  /* Read fresh each time: the platform rotates short-lived grants. */
  const assertion = (): string | undefined => {
    try {
      const raw = settings.assertionFile ? readFile(settings.assertionFile) : env[settings.assertionEnv];
      const t = raw?.trim();
      return t ? t : undefined;
    } catch {
      return undefined;
    }
  };

  return {
    agent() {
      const g = readGrant(assertion(), now());
      if (!g) return undefined;
      const key = `${g.iss}\u0000${g.sub}`;
      return { key, label: agentLabel(g.sub), hash: hashAgent(key, salt) };
    },
    async accessToken() {
      const raw = assertion();
      const t = now();
      if (cached && cached.grant === raw && cached.until > t) return cached.token;
      cached = undefined;
      const grant = readGrant(raw, t);
      if (!raw || !grant) return undefined;
      const body = new URLSearchParams({ grant_type: JWT_BEARER, assertion: raw, resource: settings.resource });
      if (settings.scope) body.set("scope", settings.scope);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
      try {
        /* redirect: "error" so the grant is never replayed to another host. */
        const res = await fetchImpl(settings.tokenEndpoint, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: body.toString(),
          redirect: "error",
          signal: controller.signal,
        });
        if (!res.ok) return undefined;
        const data = (await res.json()) as { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
        if (typeof data.access_token !== "string" || data.access_token.length === 0 || /\s/.test(data.access_token)) return undefined;
        if (data.token_type !== undefined && (typeof data.token_type !== "string" || data.token_type.toLowerCase() !== "bearer")) return undefined;
        /* Any refresh_token in the answer is ignored: the draft says none is issued, and the gate never stores one. */
        const lifetime = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : grant.exp - t;
        const until = Math.min(t + lifetime, grant.exp) - SKEW_SEC;
        if (until > t) cached = { token: data.access_token, until, grant: raw };
        return data.access_token;
      } catch {
        return undefined;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
