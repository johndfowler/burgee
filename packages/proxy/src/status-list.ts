/* Offline status lists for intent tokens: a revoked or suspended token is refused with a recorded reason.

   Format: the IETF OAuth working group draft "Token Status List (TSL)", draft-ietf-oauth-status-list-21 (2026-06-21,
   https://datatracker.ietf.org/doc/html/draft-ietf-oauth-status-list-21), a work in progress. burgee reads the JWT form:
     - the intent token names its entry: status.status_list = { idx, uri } (Section 6.2);
     - the operator saves the Status List Token (typ "statuslist+jwt") to a file beside burgee.json; burgee never fetches
       it (Section 8.1 allows "alternative methods of distribution"). It is verified with the same local public keys and
       algorithm allowlist as the intent token (jose's jwtVerify, no hand-rolled crypto);
     - sub must equal the token's uri; exp is checked; iat + ttl (or iat + maxAgeSeconds when there is no ttl) must not
       have passed, so a stale saved list is refused rather than trusted (Section 8.3 freshness, applied strictly);
     - status_list.lst is DEFLATE with the ZLIB format (Node.js zlib, size-capped), bits 1, 2, 4, or 8, packed from the
       least significant bit (Section 4.1). 0x00 VALID passes; 0x01 INVALID is "revoked"; 0x02 SUSPENDED is "suspended";
       any other value is "status_unknown" (fail closed).
   Every failure refuses the token only: the gate then runs on burgee.json's own plan, exactly as for any other bad
   token. A status list never widens anything. */
import { inflateSync } from "node:zlib";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify, type JSONWebKeySet } from "jose";

export const STATUS_LIST_TYP = "statuslist+jwt";
const MAX_LIST_TOKEN_BYTES = 1024 * 1024;
const MAX_LIST_BYTES = 16 * 1024 * 1024;

export type StatusReason = "revoked" | "suspended" | "status_unknown" | "status_unavailable" | "status_stale" | "status_list_invalid" | "no_status";
export type StatusCheck = { ok: true } | { ok: false; reason: StatusReason };

/* The status_list reference an intent token carries, or undefined when it has none. Throws nothing. */
export function statusRefOf(payload: { status?: unknown }): { idx: number; uri: string } | "malformed" | undefined {
  const s = payload.status;
  if (s === undefined) return undefined;
  if (!s || typeof s !== "object") return "malformed";
  const l = (s as { status_list?: unknown }).status_list;
  if (l === undefined) return undefined;
  if (!l || typeof l !== "object") return "malformed";
  const { idx, uri } = l as { idx?: unknown; uri?: unknown };
  if (typeof idx !== "number" || !Number.isSafeInteger(idx) || idx < 0 || typeof uri !== "string" || !uri || uri.length > 2000) return "malformed";
  return { idx, uri };
}

/* The status value at idx in a decompressed list. undefined when idx is past the end. */
export function statusAt(list: Uint8Array, bits: 1 | 2 | 4 | 8, idx: number): number | undefined {
  const bit = idx * bits;
  const byte = Math.floor(bit / 8);
  if (byte >= list.length) return undefined;
  return (list[byte]! >> (bit % 8)) & ((1 << bits) - 1);
}

/* Checks one token's entry against a saved Status List Token. now is milliseconds since 1970. */
export async function checkStatus(
  ref: { idx: number; uri: string },
  listToken: string | undefined,
  o: { keys: JSONWebKeySet; algorithms: readonly string[]; now: number; clockToleranceSeconds: number; maxAgeSeconds: number },
): Promise<StatusCheck> {
  const no = (reason: StatusReason): StatusCheck => ({ ok: false, reason });
  const t = listToken?.trim();
  if (!t) return no("status_unavailable");
  if (Buffer.byteLength(t, "utf8") > MAX_LIST_TOKEN_BYTES) return no("status_list_invalid");
  let header;
  try { header = decodeProtectedHeader(t); } catch { return no("status_list_invalid"); }
  if (typeof header.alg !== "string" || !o.algorithms.includes(header.alg)) return no("status_list_invalid");
  let payload;
  try {
    ({ payload } = await jwtVerify(t, createLocalJWKSet(o.keys), {
      algorithms: [...o.algorithms], typ: STATUS_LIST_TYP, subject: ref.uri, requiredClaims: ["sub", "iat"],
      currentDate: new Date(o.now), clockTolerance: o.clockToleranceSeconds,
    }));
  } catch (e) {
    return no((e as { code?: string }).code === "ERR_JWT_EXPIRED" ? "status_stale" : (e as { claim?: string }).claim === "sub" ? "status_unavailable" : "status_list_invalid");
  }
  const iat = payload.iat!;
  const ttl = typeof payload.ttl === "number" && payload.ttl > 0 ? payload.ttl : undefined;
  if ((iat + Math.min(ttl ?? o.maxAgeSeconds, o.maxAgeSeconds) + o.clockToleranceSeconds) * 1000 < o.now) return no("status_stale");
  const sl = payload.status_list as { bits?: unknown; lst?: unknown } | undefined;
  if (!sl || typeof sl !== "object" || ![1, 2, 4, 8].includes(sl.bits as number) || typeof sl.lst !== "string" || !/^[A-Za-z0-9_-]+$/.test(sl.lst)) return no("status_list_invalid");
  let list: Buffer;
  try { list = inflateSync(Buffer.from(sl.lst, "base64url"), { maxOutputLength: MAX_LIST_BYTES }); } catch { return no("status_list_invalid"); }
  const v = statusAt(list, sl.bits as 1 | 2 | 4 | 8, ref.idx);
  if (v === undefined) return no("status_unavailable");
  if (v === 0) return { ok: true };
  if (v === 1) return no("revoked");
  if (v === 2) return no("suspended");
  return no("status_unknown");
}
