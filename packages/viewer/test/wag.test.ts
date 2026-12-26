import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { requireAgent } from "../lib/access.js";
import { parseAlgorithms, verifyAgentAccessToken, wagConfig, type WagConfig } from "../lib/wag.js";

/* Offline: keys are generated here and served from a local JWK Set. No network, no live authorization server. */
const ISSUER = "https://as.example.test";
const AUDIENCE = "https://viewer.example.test";
const AGENT = "a".repeat(40);
const REVIEWER = "r".repeat(40);
const ENV = {
  BURGEE_WAG_ISSUER: ISSUER,
  BURGEE_WAG_JWKS_URL: `${ISSUER}/jwks`,
  BURGEE_WAG_AUDIENCE: AUDIENCE,
  BURGEE_WAG_ALGORITHMS: "ES256",
  BURGEE_REVIEWER_TOKEN: REVIEWER,
};

type Keys = { privateKey: CryptoKey; jwk: JWK };
let es256: Keys;
let other: Keys;
let rs256: Keys;
let keys: ReturnType<typeof createLocalJWKSet>;
const cfg = (): WagConfig => wagConfig(ENV)!;

async function pair(alg: string, kid: string): Promise<Keys> {
  const { privateKey, publicKey } = await generateKeyPair(alg, { extractable: true });
  return { privateKey, jwk: { ...(await exportJWK(publicKey)), kid, alg } };
}

async function token(k: Keys, alg: string, claims: Record<string, unknown> = {}, opts: { typ?: string; exp?: number | string; aud?: string; iss?: string } = {}): Promise<string> {
  let jwt = new SignJWT({ scope: "approvals", ...claims })
    .setProtectedHeader({ alg, kid: k.jwk.kid!, ...(opts.typ ? { typ: opts.typ } : {}) })
    .setIssuer(opts.iss ?? ISSUER)
    .setAudience(opts.aud ?? AUDIENCE)
    .setSubject("agent/7f3d9as3")
    .setIssuedAt()
    .setJti("t-1");
  jwt = jwt.setExpirationTime(opts.exp ?? "5m");
  return jwt.sign(k.privateKey);
}

beforeAll(async () => {
  es256 = await pair("ES256", "k1");
  other = await pair("ES256", "k-other");
  rs256 = await pair("RS256", "k-rsa");
  keys = createLocalJWKSet({ keys: [es256.jwk, rs256.jwk] });
});

describe("WAG settings", () => {
  it("stays off unless issuer, JWKS URL, audience, and an algorithm allowlist are all set", () => {
    expect(wagConfig({})).toBeUndefined();
    expect(wagConfig({ ...ENV, BURGEE_WAG_ALGORITHMS: "" })).toBeUndefined();
    expect(wagConfig({ ...ENV, BURGEE_WAG_JWKS_URL: "http://as.example.test/jwks" })).toBeUndefined();
    expect(wagConfig({ ...ENV, BURGEE_WAG_AUDIENCE: undefined })).toBeUndefined();
    expect(cfg()).toMatchObject({ issuer: ISSUER, audience: AUDIENCE, algorithms: ["ES256"], only: false });
  });

  it("never accepts none, and refuses a malformed allowlist instead of guessing", () => {
    expect(parseAlgorithms("none")).toBeUndefined();
    expect(parseAlgorithms("ES256,none")).toBeUndefined();
    expect(parseAlgorithms("ES256,NONE")).toBeUndefined();
    expect(parseAlgorithms("ES256, ES256 ,EdDSA")).toEqual(["ES256", "EdDSA"]);
    expect(parseAlgorithms("ES256;rm")).toBeUndefined();
  });
});

describe("WAG access token verification", () => {
  it("accepts a valid token and names the agent", async () => {
    const agent = await verifyAgentAccessToken(await token(es256, "ES256"), cfg(), keys);
    expect(agent?.id).toBe("agent/7f3d9as3");
    expect(agent?.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("rejects an algorithm that is not on the allowlist, even with a key that verifies it", async () => {
    expect(await verifyAgentAccessToken(await token(rs256, "RS256"), cfg(), keys)).toBeUndefined();
    /* The same token passes once the operator lists RS256: the change is config, not code. */
    const both = wagConfig({ ...ENV, BURGEE_WAG_ALGORITHMS: "ES256,RS256" })!;
    expect(await verifyAgentAccessToken(await token(rs256, "RS256"), both, keys)).toBeDefined();
  });

  it("rejects an unsigned (alg none) token", async () => {
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${enc({ alg: "none" })}.${enc({ iss: ISSUER, aud: AUDIENCE, sub: "x", exp: now + 300 })}.`;
    expect(await verifyAgentAccessToken(unsigned, cfg(), keys)).toBeUndefined();
  });

  it("rejects expired, wrong-audience, wrong-issuer, and wrong-key tokens", async () => {
    const past = Math.floor(Date.now() / 1000) - 120;
    expect(await verifyAgentAccessToken(await token(es256, "ES256", {}, { exp: past }), cfg(), keys)).toBeUndefined();
    expect(await verifyAgentAccessToken(await token(es256, "ES256", {}, { aud: "https://as.example.test" }), cfg(), keys)).toBeUndefined();
    expect(await verifyAgentAccessToken(await token(es256, "ES256", {}, { iss: "https://evil.example.test" }), cfg(), keys)).toBeUndefined();
    const forged = await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(ISSUER).setAudience(AUDIENCE)
      .setSubject("agent/x").setExpirationTime("5m").sign(other.privateKey);
    expect(await verifyAgentAccessToken(forged, cfg(), keys)).toBeUndefined();
  });

  it("refuses the grant itself (typ oauth-wag+jwt) presented as an access token", async () => {
    expect(await verifyAgentAccessToken(await token(es256, "ES256", {}, { typ: "oauth-wag+jwt" }), cfg(), keys)).toBeUndefined();
  });

  it("enforces a configured access token typ", async () => {
    const typed = wagConfig({ ...ENV, BURGEE_WAG_TOKEN_TYPE: "at+jwt" })!;
    expect(await verifyAgentAccessToken(await token(es256, "ES256"), typed, keys)).toBeUndefined();
    expect(await verifyAgentAccessToken(await token(es256, "ES256", {}, { typ: "at+jwt" }), typed, keys)).toBeDefined();
  });

  it("cleans an odd sub into a safe label", async () => {
    const t = await new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "k1" }).setIssuer(ISSUER).setAudience(AUDIENCE)
      .setSubject("agent <script>" + "x".repeat(100)).setExpirationTime("5m").sign(es256.privateKey);
    const agent = await verifyAgentAccessToken(t, cfg(), keys);
    expect(agent?.id).toMatch(/^[A-Za-z0-9_.:/-]{1,64}$/);
  });
});

describe("agent routes with WAG", () => {
  const req = (bearer?: string) => new Request("http://x/", bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {});

  it("is off (503) with neither the static token nor WAG", async () => {
    expect((await requireAgent(req("x"), { BURGEE_REVIEWER_TOKEN: REVIEWER }, keys)).refused?.status).toBe(503);
    /* WAG only, with a mistake in another WAG setting: the static token stays off. */
    const STATIC = "s".repeat(40);
    expect((await requireAgent(req(STATIC), { ...ENV, BURGEE_AGENT_TOKEN: STATIC, BURGEE_WAG_ONLY: "1", BURGEE_WAG_ALGORITHMS: "ES256 RS256" }, keys)).refused?.status).toBe(503);
  });

  it("accepts a verified token and reports the agent; anything else is 401, never allow", async () => {
    const ok = await requireAgent(req(await token(es256, "ES256")), ENV, keys);
    expect(ok.refused).toBeUndefined();
    expect(ok.agent?.id).toBe("agent/7f3d9as3");
    expect((await requireAgent(req(), ENV, keys)).refused?.status).toBe(401);
    expect((await requireAgent(req("not-a-jwt"), ENV, keys)).refused?.status).toBe(401);
    expect((await requireAgent(req(await token(rs256, "RS256")), ENV, keys)).refused?.status).toBe(401);
    expect((await requireAgent(req(REVIEWER), ENV, keys)).refused?.status).toBe(401);
  });

  it("keeps the static agent token working beside WAG, and drops it with BURGEE_WAG_ONLY=1", async () => {
    const both = { ...ENV, BURGEE_AGENT_TOKEN: AGENT };
    const viaStatic = await requireAgent(req(AGENT), both, keys);
    expect(viaStatic.refused).toBeUndefined();
    expect(viaStatic.agent).toBeUndefined();
    expect((await requireAgent(req(AGENT), { ...both, BURGEE_WAG_ONLY: "1" }, keys)).refused?.status).toBe(401);
  });

  it("stays closed when the static tokens are equal, even with WAG set", async () => {
    const same = { ...ENV, BURGEE_AGENT_TOKEN: REVIEWER };
    expect((await requireAgent(req(await token(es256, "ES256")), same, keys)).refused?.status).toBe(503);
  });
});

describe("approval record", () => {
  it("records the verified agent for reviewers, and leaves it out with the static token", async () => {
    const { createTier2Approval, listPendingApprovals, resetApprovalsForTests } = await import("../lib/approval-store.js");
    resetApprovalsForTests();
    const body = { sessionId: "s1", tool: "shell", kind: "execute", tier: 2, signals: ["network"], cost: 10, spent: 10, cap: 100 };
    const inputs: unknown[] = [];
    const start = async (input: unknown) => { inputs.push(input); return { runId: `run_${inputs.length}` }; };
    await createTier2Approval(body, start, { id: "agent/7f3d9as3", fingerprint: "0123456789abcdef" });
    await createTier2Approval(body, start);
    const [plain, withAgent] = listPendingApprovals();
    expect(withAgent?.agent?.id).toBe("agent/7f3d9as3");
    expect(plain?.agent).toBeUndefined();
    expect(inputs[0]).toMatchObject({ agent: "agent/7f3d9as3" });
  });
});
