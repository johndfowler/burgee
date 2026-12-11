import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";

/* Optional: the agent-side routes accept a short-lived OAuth access token instead of BURGEE_AGENT_TOKEN.

   The token comes from an OAuth authorization server (AS) that the gate reached with a Workload Authorization Grant
   (WAG, draft-carleton-workload-authz-grant-02, an IETF individual draft, not a standard): the platform's Workload
   Identity Provider signs a JWT naming one agent, the gate presents it at the AS token endpoint as an RFC 7523
   jwt-bearer grant, and the AS answers with an access token under its own policy. Here the viewer is only the
   resource server: it never sees the grant, and it trusts one configured AS (issuer + JWKS URL).

   Verification is jose's jwtVerify (no hand-rolled crypto). Tighten-only: a missing, malformed, expired, wrongly
   signed, wrong-issuer, wrong-audience, or unlisted-algorithm token is a 401. It never falls back to allow, and a
   bearer that is not the static agent token is never compared with it again after a failed verify.

   Settings (all server-side environment variables; WAG stays off unless all four are set and valid):
     BURGEE_WAG_ISSUER      the AS issuer identifier (https URL), matched exactly against the token's iss
     BURGEE_WAG_JWKS_URL    the AS JWK Set URL (https), fetched and cached by jose
     BURGEE_WAG_AUDIENCE    this viewer's resource identifier, matched against the token's aud
     BURGEE_WAG_ALGORITHMS  comma-separated JWS algorithm allowlist, such as ES256 or ES256,EdDSA. Required, no
                            default: the algorithm is never taken from the token header alone, and "none" is never
                            accepted. Operators change algorithms (for example at a post-quantum cutover) here,
                            without a code change; see docs/threat-model.md for what is and is not claimed.
     BURGEE_WAG_TOKEN_TYPE  optional: require this JWT typ header on access tokens (for example at+jwt, RFC 9068).
                            A token typed oauth-wag+jwt is always refused: that is the grant itself, not an access token.
     BURGEE_WAG_ONLY        optional: "1" turns the static BURGEE_AGENT_TOKEN off for the agent routes. */

type Env = Record<string, string | undefined>;

export type WagConfig = {
  issuer: string;
  jwksUrl: URL;
  audience: string;
  algorithms: string[];
  tokenType?: string;
  only: boolean;
};

/* The agent named by a verified access token. Shown to reviewers; never used to decide anything on its own. */
export type VerifiedAgent = {
  /* The token's sub, cleaned to a safe label (at most 64 characters). */
  id: string;
  /* First 16 hex characters of SHA-256(issuer, NUL, sub): records are keyed on issuer and sub together, never sub alone
     (draft-carleton-workload-authz-grant-02, Section 4). Not salted; it is a key, not a secret. */
  fingerprint: string;
};

const ALG = /^[A-Za-z0-9+_-]{2,32}$/;
const httpsUrl = (value: string | undefined): URL | undefined => {
  if (!value) return undefined;
  try {
    const u = new URL(value);
    if (u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))) return u;
  } catch {
    /* not a URL */
  }
  return undefined;
};

/* Parses the algorithm allowlist. Returns undefined (WAG off) when it is empty, names "none", or has a bad entry. */
export function parseAlgorithms(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length) return undefined;
  if (list.some((a) => a.toLowerCase() === "none" || !ALG.test(a))) return undefined;
  return [...new Set(list)];
}

/* Returns the WAG settings, or undefined when WAG is off (any required setting missing or invalid). */
export function wagConfig(env: Env = process.env): WagConfig | undefined {
  const issuer = env.BURGEE_WAG_ISSUER;
  const jwksUrl = httpsUrl(env.BURGEE_WAG_JWKS_URL);
  const audience = env.BURGEE_WAG_AUDIENCE;
  const algorithms = parseAlgorithms(env.BURGEE_WAG_ALGORITHMS);
  if (!httpsUrl(issuer) || !jwksUrl || !audience || !algorithms) return undefined;
  const tokenType = env.BURGEE_WAG_TOKEN_TYPE?.trim() || undefined;
  return { issuer: issuer!, jwksUrl, audience, algorithms, ...(tokenType ? { tokenType } : {}), only: env.BURGEE_WAG_ONLY === "1" };
}

const jwksCache = new Map<string, JWTVerifyGetKey>();
function remoteKeys(url: URL): JWTVerifyGetKey {
  let keys = jwksCache.get(url.href);
  if (!keys) {
    keys = createRemoteJWKSet(url);
    jwksCache.set(url.href, keys);
  }
  return keys;
}

const safeLabel = (raw: string): string => {
  const cleaned = raw.replace(/[^A-Za-z0-9_.:/-]/g, "_").slice(0, 64);
  return cleaned.length ? cleaned : "agent";
};

/* The typ of a WAG assertion (draft-carleton-workload-authz-grant-02, Section 5.1). */
export const WAG_ASSERTION_TYP = "oauth-wag+jwt";

/* Verifies an access token. Returns the agent, or undefined for any failure (the caller answers 401).
   `keys` is for tests: a local JWK Set instead of the configured URL. */
export async function verifyAgentAccessToken(
  token: string,
  cfg: WagConfig,
  keys: JWTVerifyGetKey = remoteKeys(cfg.jwksUrl),
): Promise<VerifiedAgent | undefined> {
  try {
    const { payload, protectedHeader } = await jwtVerify(token, keys, {
      issuer: cfg.issuer,
      audience: cfg.audience,
      algorithms: cfg.algorithms,
      requiredClaims: ["exp", "sub"],
      clockTolerance: 5,
      ...(cfg.tokenType ? { typ: cfg.tokenType } : {}),
    });
    /* The grant itself is not an access token: refuse it even if someone pointed the audience at this viewer. */
    if (typeof protectedHeader.typ === "string" && protectedHeader.typ.toLowerCase().replace(/^application\//, "") === WAG_ASSERTION_TYP) return undefined;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) return undefined;
    const fingerprint = createHash("sha256").update(`${cfg.issuer}\u0000${payload.sub}`, "utf8").digest("hex").slice(0, 16);
    return { id: safeLabel(payload.sub), fingerprint };
  } catch {
    /* Expired, bad signature, wrong iss/aud/alg/typ, JWKS unreachable: all refuse. */
    return undefined;
  }
}

export function resetWagCacheForTests(): void {
  jwksCache.clear();
}
