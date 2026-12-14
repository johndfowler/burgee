/* Offline status lists for intent tokens (status-list.ts, draft-ietf-oauth-status-list-21), 1.0 item 16.
   Keys are generated per run; nothing is fetched. */
import { deflateSync } from "node:zlib";
import { exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { describe, expect, it } from "vitest";
import { parseConfig, intentSettingsOf } from "../src/config.js";
import { INTENT_REASONS, verifyIntentToken } from "../src/intent-token.js";
import { checkStatus, statusAt, statusRefOf } from "../src/status-list.js";

const NOW = Date.parse("2026-12-14T20:00:00Z");
const iat = Math.floor(NOW / 1000) - 60;
const URI = "https://issuer.example/statuslists/1";
const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const other = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const keys: JSONWebKeySet = { keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA" }] };

const intentToken = (status?: unknown) => new SignJWT({
  client_id: "agent-1", intent: { intent_id: "i-1", approval_context: "explicit_consent_ui" },
  authorization_details: [{ type: "urn:burgee:plan-action", actions: ["read"] }], ...(status === undefined ? {} : { status }),
}).setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "intent+jwt" }).setIssuer("https://issuer.example").setSubject("user-1")
  .setAudience("burgee-gate").setIssuedAt(iat).setExpirationTime(iat + 600).setJti("jti-" + Math.random()).sign(privateKey);

/* A list of `values` (one per index) at `bits` per entry, packed from the least significant bit. */
const pack = (values: number[], bits: 1 | 2 | 4 | 8) => {
  const out = new Uint8Array(Math.ceil((values.length * bits) / 8));
  values.forEach((v, i) => { const b = i * bits; out[b >> 3]! |= v << (b % 8); });
  return deflateSync(out).toString("base64url");
};
const listToken = (values: number[], bits: 1 | 2 | 4 | 8 = 2, over: { sub?: string; iat?: number; exp?: number; ttl?: number; key?: CryptoKey | import("jose").KeyLike; typ?: string } = {}) => {
  const j = new SignJWT({ status_list: { bits, lst: pack(values, bits) }, ...(over.ttl ? { ttl: over.ttl } : {}) })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: over.typ ?? "statuslist+jwt" }).setSubject(over.sub ?? URI).setIssuedAt(over.iat ?? iat);
  if (over.exp) j.setExpirationTime(over.exp);
  return j.sign(over.key ?? privateKey);
};
const settings = (over: object = {}) => ({ issuer: "https://issuer.example", audience: "burgee-gate", keys, algorithms: ["EdDSA"] as const, maxLifetimeSeconds: 3600, clockToleranceSeconds: 0, requireCnf: false, now: NOW, ...over });

describe("status list encoding (Section 4.1)", () => {
  it("reads the draft's own 1-bit example: 0xB9 0xA3", () => {
    const list = Uint8Array.from([0xb9, 0xa3]);
    const want = [1, 0, 0, 1, 1, 1, 0, 1, 1, 1, 0, 0, 0, 1, 0, 1];
    want.forEach((v, i) => expect(statusAt(list, 1, i), String(i)).toBe(v));
    expect(statusAt(list, 1, 16)).toBeUndefined();
  });
  it("reads 2, 4, and 8 bits per entry", () => {
    expect(statusAt(Uint8Array.from([0b10_01_00_11]), 2, 0)).toBe(3);
    expect(statusAt(Uint8Array.from([0b10_01_00_11]), 2, 3)).toBe(2);
    expect(statusAt(Uint8Array.from([0x21]), 4, 1)).toBe(2);
    expect(statusAt(Uint8Array.from([7, 9]), 8, 1)).toBe(9);
  });
  it("finds the reference in the token, or says it is malformed", () => {
    expect(statusRefOf({})).toBeUndefined();
    expect(statusRefOf({ status: { status_list: { idx: 3, uri: URI } } })).toEqual({ idx: 3, uri: URI });
    expect(statusRefOf({ status: { status_list: { idx: -1, uri: URI } } })).toBe("malformed");
    expect(statusRefOf({ status: { status_list: { idx: 1.5, uri: URI } } })).toBe("malformed");
    expect(statusRefOf({ status: "x" })).toBe("malformed");
  });
});

describe("verifyIntentToken with a saved status list", () => {
  const ref = (idx: number) => ({ status_list: { idx, uri: URI } });
  it("VALID passes; INVALID is revoked; SUSPENDED is suspended; other values fail closed", async () => {
    const list = await listToken([0, 1, 2, 3]);
    expect((await verifyIntentToken(await intentToken(ref(0)), settings({ statusList: list }))).status).toBe("verified");
    expect((await verifyIntentToken(await intentToken(ref(1)), settings({ statusList: list }))).reason).toBe("revoked");
    expect((await verifyIntentToken(await intentToken(ref(2)), settings({ statusList: list }))).reason).toBe("suspended");
    expect((await verifyIntentToken(await intentToken(ref(3)), settings({ statusList: list }))).reason).toBe("status_unknown");
    expect((await verifyIntentToken(await intentToken(ref(99)), settings({ statusList: list }))).reason).toBe("status_unavailable");
  });
  it("a missing, stale, expired, wrongly signed, wrongly typed, or wrong-subject list refuses the token", async () => {
    const t = await intentToken(ref(0));
    expect((await verifyIntentToken(t, settings({ statusList: undefined }))).reason).toBe("status_unavailable");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { iat: iat - 90_000 }) }))).reason).toBe("status_stale");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { ttl: 30, iat: iat - 100 }) }))).reason).toBe("status_stale");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { exp: iat + 10 }) }))).reason).toBe("status_stale");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { key: other.privateKey }) }))).reason).toBe("status_list_invalid");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { typ: "JWT" }) }))).reason).toBe("status_list_invalid");
    expect((await verifyIntentToken(t, settings({ statusList: await listToken([0], 2, { sub: "https://issuer.example/statuslists/2" }) }))).reason).toBe("status_unavailable");
    expect((await verifyIntentToken(t, settings({ statusList: "not a jwt" }))).reason).toBe("status_list_invalid");
  });
  it("a token with no status entry passes unless requireStatus; without a configured list the claim is not read", async () => {
    const list = await listToken([0]);
    expect((await verifyIntentToken(await intentToken(), settings({ statusList: list }))).status).toBe("verified");
    expect((await verifyIntentToken(await intentToken(), settings({ statusList: list, requireStatus: true }))).reason).toBe("no_status");
    expect((await verifyIntentToken(await intentToken(ref(1)), settings())).status).toBe("verified");
    expect((await verifyIntentToken(await intentToken({ status_list: "x" }), settings({ statusList: list }))).reason).toBe("missing_claim");
  });
  it("every status reason is a published reason code", () => {
    for (const r of ["revoked", "suspended", "status_unknown", "status_unavailable", "status_stale", "status_list_invalid", "no_status"]) expect(INTENT_REASONS).toContain(r);
  });
  it("checkStatus caps the decompressed size", async () => {
    const huge = deflateSync(Buffer.alloc(20 * 1024 * 1024)).toString("base64url");
    const t = await new SignJWT({ status_list: { bits: 1, lst: huge } }).setProtectedHeader({ alg: "EdDSA", kid: "k1", typ: "statuslist+jwt" }).setSubject(URI).setIssuedAt(iat).sign(privateKey);
    expect(await checkStatus({ idx: 0, uri: URI }, t, { keys, algorithms: ["EdDSA"], now: NOW, clockToleranceSeconds: 0, maxAgeSeconds: 86_400 })).toEqual({ ok: false, reason: "status_list_invalid" });
  });
});

describe("burgee.json plan.intentToken.statusList", () => {
  it("is optional, resolved next to burgee.json, with requireStatus false and a one-day maximum age by default", () => {
    const c = parseConfig({ plan: { intentToken: { file: "t.jwt", keys: "k.json", issuer: "i", audience: "a", statusList: "status.jwt" } } });
    const s = intentSettingsOf(c)!;
    expect(s.statusListFile).toBe("status.jwt");
    expect(s.requireStatus).toBe(false);
    expect(s.statusMaxAgeSeconds).toBe(86_400);
    expect(intentSettingsOf(parseConfig({ plan: { intentToken: { file: "t.jwt", keys: "k.json", issuer: "i", audience: "a" } } }))!.statusListFile).toBeUndefined();
  });
});
