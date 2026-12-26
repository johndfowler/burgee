/* Signed intent tokens: a declared plan carried in a signed JSON Web Token (JWT), verified offline.

   The token format follows the IETF individual Internet-Draft draft-chen-oauth-agent-intent-token-05, "The Intent
   Token - A Credential for Delegated User Intent" (https://datatracker.ietf.org/doc/html/draft-chen-oauth-agent-intent-token-05).
   That draft is a work in progress with no formal standing. burgee reads the parts that fit a local gate and says which
   it leaves out (docs/adr/0018-signed-intent-tokens-and-hand-back.md):
     - header: typ "intent+jwt" (or "application/intent+jwt"); alg on an explicit allowlist of asymmetric algorithms
       (EdDSA, ES256, ...). "none" and anything unlisted are refused before any key is used; a symmetric algorithm
       (HS256) cannot even be listed.
     - claims: iss, sub, aud, iat, exp, jti, client_id, intent.intent_id, intent.approval_context, and
       authorization_details (Rich Authorization Requests, RFC 9396). exp, nbf, and iat are checked against the clock;
       the lifetime (exp - iat) must stay under a published maximum (Section 2.2 of the draft).
     - cnf (proof of possession, RFC 7800): by default the token must carry cnf.jkt, the RFC 7638 thumbprint of this
       burgee's ledger signing key (Ed25519). Only the process that holds that private key can use the token, so a
       copied token is not a bearer token for another burgee. requireCnf: false turns this off (a deviation from the
       draft, recorded in the docs).
     - authorization_details entries of type "urn:burgee:plan-action" become plan actions: RAR "actions" are tool kinds,
       plus burgee's own "commands", "paths", "branches", and "hosts" (the same shapes as burgee.json). Entries of any
       other type grant nothing. "return_to_user_actions" (tool kinds or command prefixes) hand a matching call back to a
       person even inside the plan.

   Keys are local: a JSON Web Key Set (JWK Set) file of public keys, named in burgee.json. Nothing is fetched; there is
   no network call. Revocation is offline: when burgee.json names a saved Status List Token
   (draft-ietf-oauth-status-list-21), a token whose entry is revoked or suspended, or whose list is missing, stale, or
   invalid, is refused with a fixed reason (status-list.ts). A token that verifies is then claimed once in a local record of used token ids (intent-replay.ts):
   the same token, or another with the same issuer and jti, is refused as replayed on any later run.
   Verification is jose's jwtVerify (a maintained library, no hand-rolled JWT parsing or crypto).

   What a verified token can do: only narrow. A call is in plan only when the token covers it (and burgee.json's own
   plan, when there is one, covers it too). A plan made from a token alone never lowers a tier. Tier 3 never moves.
   An invalid, expired, or unverifiable token fails closed: the gate runs as if the token were absent (burgee.json's
   plan, or none) and records the reason code. A token never widens what burgee.json allows.

   What is recorded: the reason code, the SHA-256 of the token and of its jti (never the raw token, its claims, or the
   plan's paths and commands). */
import { posix } from "node:path";
import { createHash, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { calculateJwkThumbprint, createLocalJWKSet, decodeProtectedHeader, errors, exportJWK, jwtVerify, type JSONWebKeySet, type JWTPayload } from "jose";
import { z } from "zod";
import { narrowPlan, type Plan, type PlanAction } from "./core/index.js";
import { replayIdOf } from "./intent-replay.js";
import { checkStatus, statusRefOf } from "./status-list.js";

/* Asymmetric JWS algorithms burgee will list. HS256 and the other symmetric algorithms are not here, so they cannot be allowed. */
export const INTENT_ALGORITHMS = ["EdDSA", "Ed25519", "ES256", "ES384", "PS256", "PS384"] as const;
export type IntentAlgorithm = (typeof INTENT_ALGORITHMS)[number];
export const DEFAULT_INTENT_ALGORITHMS: readonly IntentAlgorithm[] = ["EdDSA", "ES256"];
export const INTENT_TYP = "intent+jwt";
export const BURGEE_RAR_TYPE = "urn:burgee:plan-action";
/* approval_context values the draft defines that burgee accepts. device_attested_instruction needs an extension
   profile burgee does not implement, so the draft says to reject it (Section 5). */
export const APPROVAL_CONTEXTS = ["explicit_consent_ui", "attested_instruction"] as const;
const MAX_TOKEN_BYTES = 16_384;

/* Fixed reason codes. Telemetry and the ledger record these, never the token or its claims. */
export const INTENT_REASONS = [
  "verified", "missing", "too_large", "malformed", "wrong_type", "alg_none", "alg_not_allowed", "unknown_key", "bad_signature",
  "expired", "not_yet_valid", "issued_in_future", "lifetime_too_long", "wrong_issuer", "wrong_audience", "wrong_client",
  "missing_claim", "unsupported_approval_context", "no_binding_key", "no_cnf", "binding_mismatch", "bad_plan",
  "bound_to_another_session", "replayed", "replay_store_unavailable", "no_replay_store",
  "revoked", "suspended", "status_unknown", "status_unavailable", "status_stale", "status_list_invalid", "no_status",
] as const;
export type IntentReason = (typeof INTENT_REASONS)[number];

export type IntentSettings = {
  issuer: string;
  audience: string;
  algorithms: readonly IntentAlgorithm[];
  clientId?: string;
  maxLifetimeSeconds: number;
  clockToleranceSeconds: number;
  requireCnf: boolean;
  /* Offline status list (status-list.ts). statusList is the saved Status List Token's text when one is configured
     (undefined when the file is missing; leave the key out entirely when none is configured). */
  requireStatus?: boolean;
  statusMaxAgeSeconds?: number;
};

export type IntentResult =
  | { status: "verified"; reason: "verified"; plan: Plan; tokenHash: string; jtiHash: string; replayId: string; expiresAt: number }
  | { status: "rejected"; reason: IntentReason; tokenHash?: string; jtiHash?: string };

const sha256 = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
/* The id burgee records for a token: the first 16 hex characters of its SHA-256 (the ledger event keeps all 64). */
export const intentIdOf = (tokenHash: string): string => tokenHash.slice(0, 16);

/* Reads a JWK Set file of public keys. A private key in it ("d") is an error: the gate never needs one. */
export function loadIntentKeys(file: string): JSONWebKeySet {
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  const set = z.strictObject({ keys: z.array(z.looseObject({ kty: z.string() })).min(1).max(20) }).parse(raw);
  for (const k of set.keys) {
    if ("d" in k || "p" in k || "q" in k || "k" in k) throw new Error(`burgee: the intent token key file holds a private or symmetric key; give it public keys only: ${file}`);
    if (!["OKP", "EC", "RSA"].includes(k.kty)) throw new Error(`burgee: the intent token key file holds a key type burgee does not use (${k.kty}): ${file}`);
  }
  return set as JSONWebKeySet;
}

/* The RFC 7638 thumbprint of an Ed25519 public key (the ledger key), as cnf.jkt carries it. */
export async function jktOf(publicKey: KeyObject): Promise<string> {
  return calculateJwkThumbprint(await exportJWK(publicKey), "sha256");
}

/* The same shapes as burgee.json (config.ts), checked again here: a token's plan is never trusted for shape. */
const word = z.string().min(1).max(200).refine((c) => c.trim().length > 0 && !/[;&|<>()$`\\'"*?[\]{}~\n]/.test(c), "plain words only");
const glob = z.string().min(1).max(200).refine((g) => {
  const n = g.replace(/^(\.\/)+/, "");
  if (!n || n.startsWith("/") || n.startsWith("~") || n.includes("\\") || /^[A-Za-z]:/.test(n) || n.includes("$")) return false;
  const parts = n.split("/");
  return !parts.includes("..") && !parts.includes(".") && !/[*?[\]{}]/.test(parts[0]!);
});
const branch = z.string().min(1).max(200).refine((g) => !/^[*?[{]/.test(g) && !/\.\./.test(g) && !["main", "master"].some((b) => posix.matchesGlob(b, g)));
const host = z.string().min(1).max(253).regex(/^(\[?[0-9a-fA-F:]+\]?|[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)$/);
const BurgeeDetail = z.looseObject({
  type: z.literal(BURGEE_RAR_TYPE),
  actions: z.array(z.string().regex(/^[a-z_]{1,32}$/)).max(16).optional(),
  commands: z.array(word).max(100).optional(),
  paths: z.array(glob).max(100).optional(),
  branches: z.array(branch).max(100).optional(),
  hosts: z.array(host).max(100).optional(),
  return_to_user_actions: z.array(z.string().min(1).max(200).refine((c) => !/[;&|<>()$`\\'"*?[\]{}~\n]/.test(c))).max(100).optional(),
}).refine((d) => (d.actions?.length ?? 0) + (d.commands?.length ?? 0) > 0, "needs actions or commands");

/* The plan a verified token carries: burgee's entries only. Any other entry grants nothing (narrow only). */
export function planOfClaims(details: unknown, outside: "ask" | "note" | undefined, expiresAt: number): Plan | undefined {
  if (!Array.isArray(details) || details.length > 200) return undefined;
  const actions: PlanAction[] = [];
  const stepUp: string[] = [];
  for (const d of details) {
    if (!d || typeof d !== "object" || (d as { type?: unknown }).type !== BURGEE_RAR_TYPE) continue;
    const p = BurgeeDetail.safeParse(d);
    if (!p.success) return undefined;
    const a = p.data;
    actions.push({
      ...(a.actions ? { kinds: a.actions } : {}), ...(a.commands ? { commands: a.commands } : {}), ...(a.paths ? { paths: a.paths } : {}),
      ...(a.branches ? { branches: a.branches } : {}), ...(a.hosts ? { hosts: a.hosts } : {}),
    });
    stepUp.push(...(a.return_to_user_actions ?? []));
  }
  return { actions, expiresAt, narrowOnly: true, ...(outside ? { outside } : {}), ...(stepUp.length ? { stepUp: [...new Set(stepUp)] } : {}) };
}

/* jose's error, as one of burgee's fixed reason codes. */
function reasonOf(e: unknown): IntentReason {
  if (e instanceof errors.JWTExpired) return "expired";
  if (e instanceof errors.JWTClaimValidationFailed) {
    if (e.claim === "iss") return "wrong_issuer";
    if (e.claim === "aud") return "wrong_audience";
    if (e.claim === "nbf") return "not_yet_valid";
    if (e.claim === "iat") return "issued_in_future";
    if (e.claim === "typ") return "wrong_type";
    return "missing_claim";
  }
  if (e instanceof errors.JOSEAlgNotAllowed) return "alg_not_allowed";
  if (e instanceof errors.JWSSignatureVerificationFailed) return "bad_signature";
  if (e instanceof errors.JWKSNoMatchingKey || e instanceof errors.JWKSMultipleMatchingKeys) return "unknown_key";
  return "malformed";
}

/* Verifies one compact JWT offline and returns the plan it carries, or the reason it was refused. Never throws for a
   bad token: every failure is a fixed reason (fail closed). now is the clock in milliseconds since 1970. */
export async function verifyIntentToken(
  raw: string | undefined,
  o: IntentSettings & { keys: JSONWebKeySet; now: number; outside?: "ask" | "note"; bindingJkt?: string; statusList?: string | undefined },
): Promise<IntentResult> {
  if (raw === undefined) return { status: "rejected", reason: "missing" };
  const token = raw.trim();
  if (!token) return { status: "rejected", reason: "missing" };
  if (Buffer.byteLength(token, "utf8") > MAX_TOKEN_BYTES) return { status: "rejected", reason: "too_large" };
  const tokenHash = sha256(token);
  const no = (reason: IntentReason): IntentResult => ({ status: "rejected", reason, tokenHash });
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*$/.test(token)) return no("malformed");
  /* Look at the header before any key is touched: "none" and unlisted algorithms stop here. */
  let header;
  try { header = decodeProtectedHeader(token); } catch { return no("malformed"); }
  if (typeof header.alg !== "string") return no("malformed");
  if (header.alg.toLowerCase() === "none") return no("alg_none");
  if (!(o.algorithms as readonly string[]).includes(header.alg)) return no("alg_not_allowed");
  let payload: JWTPayload;
  try {
    const r = await jwtVerify(token, createLocalJWKSet(o.keys), {
      algorithms: [...o.algorithms],
      typ: INTENT_TYP,
      issuer: o.issuer,
      audience: o.audience,
      requiredClaims: ["iss", "sub", "aud", "iat", "exp", "jti"],
      currentDate: new Date(o.now),
      clockTolerance: o.clockToleranceSeconds,
      maxTokenAge: o.maxLifetimeSeconds,
    });
    payload = r.payload;
  } catch (e) { return no(reasonOf(e)); }
  const iat = payload.iat!, exp = payload.exp!;
  if (exp - iat > o.maxLifetimeSeconds) return no("lifetime_too_long");
  if (typeof payload.jti !== "string" || !payload.jti || typeof payload.client_id !== "string" || !payload.client_id) return no("missing_claim");
  if (o.clientId !== undefined && payload.client_id !== o.clientId) return no("wrong_client");
  const intent = payload.intent as { intent_id?: unknown; approval_context?: unknown } | undefined;
  if (!intent || typeof intent !== "object" || typeof intent.intent_id !== "string" || !intent.intent_id || typeof intent.approval_context !== "string") return no("missing_claim");
  if (!(APPROVAL_CONTEXTS as readonly string[]).includes(intent.approval_context)) return no("unsupported_approval_context");
  if (o.requireCnf) {
    const cnf = payload.cnf as { jkt?: unknown } | undefined;
    if (!cnf || typeof cnf.jkt !== "string") return no("no_cnf");
    if (!o.bindingJkt) return no("no_binding_key");
    if (cnf.jkt !== o.bindingJkt) return no("binding_mismatch");
  }
  const plan = planOfClaims(payload.authorization_details, o.outside, exp * 1000);
  if (!plan) return no("bad_plan");
  /* Status list (draft-ietf-oauth-status-list-21), only when burgee.json names one: checked after the token itself
     verified (Section 8.3), from the saved file, never fetched. */
  if ("statusList" in o) {
    const ref = statusRefOf(payload as { status?: unknown });
    if (ref === "malformed") return no("missing_claim");
    if (ref === undefined) { if (o.requireStatus) return no("no_status"); }
    else {
      const st = await checkStatus(ref, o.statusList, { keys: o.keys, algorithms: o.algorithms, now: o.now, clockToleranceSeconds: o.clockToleranceSeconds, maxAgeSeconds: o.statusMaxAgeSeconds ?? 86_400 });
      if (!st.ok) return no(st.reason);
    }
  }
  return { status: "verified", reason: "verified", plan, tokenHash, jtiHash: sha256(payload.jti), replayId: replayIdOf(o.issuer, payload.jti), expiresAt: exp * 1000 };
}

/* The plan the gate checks for a session: burgee.json's plan, narrowed by a verified token. Either may be absent. */
export const combinePlans = (local: Plan | undefined, token: Plan | undefined): Plan | undefined => narrowPlan(local, token);
