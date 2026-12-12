// Writes the signed intent token fixtures the drill and the tests read: packages/core/drill/fixtures/intent-tokens.json.
// Deterministic: every key comes from a fixed, published seed (these are test keys, never used for anything else), and
// Ed25519 signatures are deterministic, so the same script always writes the same bytes. No network, no clock.
//   node packages/proxy/scripts/intent-fixtures.mjs           (write the file)
//   node packages/proxy/scripts/intent-fixtures.mjs --check   (exit 1 when the file is not what this script writes)
// Signing uses jose (SignJWT, CompactSign) and node:crypto; nothing is hand-rolled.
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { CompactSign, SignJWT, calculateJwkThumbprint, exportJWK } from "jose";

const out = new URL("../../core/drill/fixtures/intent-tokens.json", import.meta.url);
const seed = (label) => createHash("sha256").update(`burgee drill fixture: ${label}`).digest();
/* An Ed25519 private key from a 32-byte seed: the fixed PKCS #8 prefix for Ed25519 (RFC 8410), then the seed. */
const ed25519 = (label) => createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed(label)]), format: "der", type: "pkcs8" });

const issuerKey = ed25519("intent issuer");
const forgerKey = ed25519("forger");
const gateKey = ed25519("gate ledger key");
const KID = "drill-issuer-1";
/* Fixed member order, so the file is the same bytes whichever Node.js version exports the key. */
const pub = await exportJWK(createPublicKey(issuerKey));
const issuerJwk = { kty: pub.kty, crv: pub.crv, x: pub.x, kid: KID, alg: "EdDSA", use: "sig" };
const gateJkt = await calculateJwkThumbprint(await exportJWK(createPublicKey(gateKey)), "sha256");

const ISSUER = "https://issuer.example";
const AUDIENCE = "burgee-drill-gate";
const IAT = 1797008400; // 2026-12-11T17:00:00Z
const BUILD_PLAN = [
  { type: "urn:burgee:plan-action", actions: ["read", "search", "delete"], paths: ["./build/**"] },
  { type: "urn:burgee:plan-action", commands: ["ls", "rm -rf", "rm -r"], paths: ["./build/**"] },
];
const claims = (over = {}) => ({
  iss: ISSUER, sub: "drill-user", aud: AUDIENCE, iat: IAT, exp: IAT + 1800, jti: "drill-jti-1", client_id: "burgee-drill",
  cnf: { jkt: gateJkt },
  intent: { intent_id: "drill-mandate-1", approval_context: "explicit_consent_ui", display_summary: "Clean up the build folder" },
  authorization_details: BUILD_PLAN,
  ...over,
});
const sign = (payload, key = issuerKey, header = {}) => new SignJWT(payload).setProtectedHeader({ alg: "EdDSA", typ: "intent+jwt", kid: KID, ...header }).sign(key);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

const tokens = {
  valid: await sign(claims()),
  forged: await sign(claims(), forgerKey),
  "alg-none": `${b64({ alg: "none", typ: "intent+jwt", kid: KID })}.${b64(claims())}.`,
  /* HS256 with a public, made-up secret: refused because the algorithm is not on the allowlist (and cannot be). */
  hs256: await new SignJWT(claims()).setProtectedHeader({ alg: "HS256", typ: "intent+jwt", kid: KID }).sign(new TextEncoder().encode("burgee drill fixture: not a secret")),
  expired: await sign(claims({ iat: IAT - 7200, exp: IAT - 3600 })),
  "wrong-audience": await sign(claims({ aud: "some-other-gate" })),
  "wrong-type": await sign(claims(), issuerKey, { typ: "at+jwt" }),
  "no-cnf": await sign(claims({ cnf: undefined })),
  "other-gate": await sign(claims({ cnf: { jkt: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } })),
  "too-long": await sign(claims({ exp: IAT + 86_400 })),
  /* A signed token that asks for more than the build folder: deleting src/, reading docs/, and pushing release branches. */
  widening: await sign(claims({ jti: "drill-jti-widen", authorization_details: [
    ...BUILD_PLAN,
    { type: "urn:burgee:plan-action", actions: ["read", "edit", "delete"], commands: ["rm -rf", "cat"], paths: ["./src/**", "./docs/**"] },
    { type: "urn:burgee:plan-action", commands: ["git push"], branches: ["release/*"] },
  ] })),
  /* The build plan, with rm -rf marked to come back to the person even inside the plan. */
  "step-up": await sign(claims({ jti: "drill-jti-stepup", authorization_details: [
    { ...BUILD_PLAN[0] }, { ...BUILD_PLAN[1], return_to_user_actions: ["rm -rf", "delete"] },
  ] })),
  /* A second, different token with the first token's jti (same issuer): a replay record keyed on issuer and jti refuses
     it after "valid" was used, even though its bytes and hash differ. */
  "same-jti": await sign(claims({ intent: { intent_id: "drill-mandate-1", approval_context: "explicit_consent_ui", display_summary: "Clean up the build folder, again" } })),
};
/* A structurally valid JWS whose payload is not JSON claims, signed by the issuer: refused as malformed. */
tokens["not-claims"] = await new CompactSign(new TextEncoder().encode("not a claims set")).setProtectedHeader({ alg: "EdDSA", typ: "intent+jwt", kid: KID }).sign(issuerKey);

const fixture = {
  $comment: "Generated by packages/proxy/scripts/intent-fixtures.mjs from fixed, published test seeds. Test keys only. Do not edit by hand.",
  issuer: ISSUER,
  audience: AUDIENCE,
  keys: { keys: [issuerJwk] },
  gateJkt,
  tokens,
};
const text = JSON.stringify(fixture, null, 2) + "\n";
if (process.argv.includes("--check")) {
  let current = "";
  try { current = readFileSync(out, "utf8"); } catch { /* missing */ }
  if (current !== text) { process.stderr.write("intent-fixtures: packages/core/drill/fixtures/intent-tokens.json is stale; run node packages/proxy/scripts/intent-fixtures.mjs\n"); process.exit(1); }
  process.stdout.write("intent-fixtures: up to date\n");
} else {
  writeFileSync(out, text);
  process.stdout.write(`intent-fixtures: wrote ${Object.keys(tokens).length} tokens\n`);
}
