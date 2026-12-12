/* The local record of used intent token ids (intent-replay.ts): one token, one run. Tokens come from the generated
   fixture (packages/core/drill/fixtures/intent-tokens.json); every other input is in test/fixtures/intent-replay.json.
   Offline: no network, no model. The race and command line checks run the built files (turbo builds before test). */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { DEFAULT_INTENT_ALGORITHMS, INTENT_REASONS, jktOf, verifyIntentToken } from "../src/intent-token.js";
import { MAX_USED_ENTRIES, admit, claimIntentToken, formatReplayStore, parseReplayStore, recordUse, replayIdOf, replayLockOf, replayStoreNextTo, type ReplayStore } from "../src/intent-replay.js";
import { loadConfig, parseConfig, replayStorePathOf } from "../src/config.js";
import { loadOrCreateKey } from "../src/ledger.js";

const FX = JSON.parse(readFileSync(new URL("./fixtures/intent-replay.json", import.meta.url), "utf8"));
const TOKENS = JSON.parse(readFileSync(new URL("../../core/drill/fixtures/intent-tokens.json", import.meta.url), "utf8"));
const NOW = Date.parse(FX.now);
const SEC = Math.floor(NOW / 1000);
const verify = (name: string, now = NOW) => verifyIntentToken(TOKENS.tokens[name], {
  issuer: TOKENS.issuer, audience: TOKENS.audience, keys: TOKENS.keys, algorithms: DEFAULT_INTENT_ALGORITHMS,
  maxLifetimeSeconds: 3600, clockToleranceSeconds: 0, requireCnf: true, bindingJkt: TOKENS.gateJkt, now,
});
const freshStore = () => join(mkdtempSync(join(tmpdir(), "burgee-replay-")), "decisions.jsonl.intent-used.json");
const claim = async (name: string, file: string | undefined, now = NOW) => claimIntentToken(await verify(name, now), { file, now, clockToleranceSeconds: 0, lockWaitMs: 0 });
const empty = (): ReplayStore => ({ version: 1, used: [] });

describe("admit: check, then record (pure)", () => {
  it("claims a new id, refuses one already there, and prunes ids whose time has passed", () => {
    const a = admit(empty(), { id: "a".repeat(64), until: SEC + 60 }, SEC);
    expect(a.outcome).toBe("claimed");
    expect(admit(a.next, { id: "a".repeat(64), until: SEC + 60 }, SEC + 30).outcome).toBe("replayed");
    /* The same second as until still counts (a token is valid until exp); one second later it is pruned. */
    expect(admit(a.next, { id: "a".repeat(64), until: SEC + 120 }, SEC + 60).outcome).toBe("replayed");
    const later = admit(a.next, { id: "b".repeat(64), until: SEC + 200 }, SEC + 61);
    expect(later.outcome).toBe("claimed");
    expect(later.next.used.map((e) => e.id[0])).toEqual(["b"]);
  });

  it("past the entry cap it refuses (full) rather than drop a live entry", () => {
    const used = Array.from({ length: MAX_USED_ENTRIES }, (_, i) => ({ id: i.toString(16).padStart(64, "0"), until: SEC + 60 }));
    const r = admit({ version: 1, used }, { id: "f".repeat(64), until: SEC + 60 }, SEC);
    expect(r.outcome).toBe("full");
    expect(r.next.used).toHaveLength(MAX_USED_ENTRIES);
  });

  it("the id is the SHA-256 of issuer and jti: two issuers never collide", () => {
    expect(replayIdOf("https://a.example", "j1")).toMatch(/^[0-9a-f]{64}$/);
    expect(replayIdOf("https://a.example", "j1")).not.toBe(replayIdOf("https://b.example", "j1"));
    expect(replayIdOf("a", "b\u0000c")).not.toBe(replayIdOf("a\u0000b", "c"));
  });
});

describe("parseReplayStore: strict, so a damaged store fails closed", () => {
  it("reads a good store and writes it back the same", () => {
    expect(parseReplayStore(formatReplayStore(FX.goodStore))).toEqual(FX.goodStore);
  });
  it("refuses every bad shape", () => {
    for (const b of FX.badStores as { why: string; text: string }[]) expect(() => parseReplayStore(b.text), b.why).toThrow();
  });
});

describe("claimIntentToken: one token, one run", () => {
  it("the first run claims the token; a second run with the same token is refused as replayed, with its hashes recorded", async () => {
    const file = freshStore();
    const first = await claim("valid", file);
    expect(first.status).toBe("verified");
    const second = await claim("valid", file);
    expect(second).toMatchObject({ status: "rejected", reason: "replayed" });
    if (first.status !== "verified" || second.status !== "rejected") throw new Error("fixture");
    expect(second.tokenHash).toBe(first.tokenHash);
    expect(second.jtiHash).toBe(first.jtiHash);
    expect(INTENT_REASONS).toEqual(expect.arrayContaining(["replayed", "replay_store_unavailable", "no_replay_store"]));
  });

  it("is keyed on issuer and jti, not the token's bytes: a different token with a used jti is refused; a fresh jti is not", async () => {
    const file = freshStore();
    expect((await claim("valid", file)).status).toBe("verified");
    const again = await claim("same-jti", file);
    expect(again.reason).toBe("replayed");
    const v = await verify("valid"), s = await verify("same-jti");
    if (v.status !== "verified" || s.status !== "verified") throw new Error("fixture");
    expect(s.tokenHash).not.toBe(v.tokenHash);
    expect(s.replayId).toBe(v.replayId);
    expect((await claim("step-up", file)).status).toBe("verified");
  });

  it("stores hashes and times only (mode 0600): never the token, its jti, or any claim", async () => {
    const file = freshStore();
    await claim("valid", file);
    await claim("step-up", file);
    const text = readFileSync(file, "utf8");
    const store = parseReplayStore(text);
    expect(store.used).toHaveLength(2);
    const v = await verify("valid");
    if (v.status !== "verified") throw new Error("fixture");
    expect(store.used[0]).toEqual({ id: v.replayId, until: Math.floor(v.expiresAt / 1000) });
    for (const t of Object.values(TOKENS.tokens) as string[]) for (const part of t.split(".").filter((p) => p.length > 8)) expect(text).not.toContain(part);
    for (const w of FX.neverStored as string[]) expect(text, w).not.toContain(w);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(existsSync(replayLockOf(file))).toBe(false);
  });

  it("a used entry is pruned after its token expires (the token itself is then refused as expired)", async () => {
    const file = freshStore();
    await claim("valid", file);
    const after = Date.parse(FX.afterExpiry);
    expect((await claim("valid", file, after)).reason).toBe("expired");
    const v = await verify("step-up");
    if (v.status !== "verified") throw new Error("fixture");
    expect(recordUse(file, { id: "c".repeat(64), until: Math.floor(after / 1000) + 60 }, { now: after })).toBe("claimed");
    expect(parseReplayStore(readFileSync(file, "utf8")).used.map((e) => e.id)).toEqual(["c".repeat(64)]);
  });

  it("the clock tolerance extends how long an entry is kept", async () => {
    const file = freshStore();
    const v = await verify("valid");
    claimIntentToken(v, { file, now: NOW, clockToleranceSeconds: 30, lockWaitMs: 0 });
    if (v.status !== "verified") throw new Error("fixture");
    expect(parseReplayStore(readFileSync(file, "utf8")).used[0]!.until).toBe(Math.floor(v.expiresAt / 1000) + 30);
  });

  it("a refused token passes through untouched and never touches the store", async () => {
    const file = freshStore();
    const r = await claim("forged", file);
    expect(r.reason).toBe("bad_signature");
    expect(existsSync(file)).toBe(false);
  });
});

describe("fail closed: a store burgee cannot use refuses the token", () => {
  it("no store at all: no_replay_store", async () => {
    expect((await claim("valid", undefined)).reason).toBe("no_replay_store");
  });

  it("a damaged store: replay_store_unavailable, and the store is left as it was (never reset)", async () => {
    for (const b of FX.badStores as { why: string; text: string }[]) {
      const file = freshStore();
      writeFileSync(file, b.text);
      const errors: string[] = [];
      const r = claimIntentToken(await verify("valid"), { file, now: NOW, clockToleranceSeconds: 0, lockWaitMs: 0, onStoreError: (m) => errors.push(m) });
      expect(r.reason, b.why).toBe("replay_store_unavailable");
      expect(readFileSync(file, "utf8"), b.why).toBe(b.text);
      expect(errors, b.why).toHaveLength(1);
      expect(existsSync(replayLockOf(file)), b.why).toBe(false);
    }
  });

  it("a held lock: replay_store_unavailable after the wait, and the lock is not broken", async () => {
    const file = freshStore();
    writeFileSync(replayLockOf(file), "1\n");
    const errors: string[] = [];
    const t0 = Date.now();
    const r = claimIntentToken(await verify("valid"), { file, now: NOW, clockToleranceSeconds: 0, lockWaitMs: 100, onStoreError: (m) => errors.push(m) });
    expect(r.reason).toBe("replay_store_unavailable");
    expect(Date.now() - t0).toBeGreaterThanOrEqual(90);
    expect(errors[0]).toContain("the lock is held");
    expect(existsSync(replayLockOf(file))).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  it("a folder that does not exist: replay_store_unavailable", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "burgee-replay-")), "missing", "used.json");
    expect((await claim("valid", file)).reason).toBe("replay_store_unavailable");
  });

  it("a full store: replay_store_unavailable", async () => {
    const file = freshStore();
    const used = Array.from({ length: MAX_USED_ENTRIES }, (_, i) => ({ id: i.toString(16).padStart(64, "0"), until: SEC + 3600 }));
    writeFileSync(file, formatReplayStore({ version: 1, used }));
    expect((await claim("valid", file)).reason).toBe("replay_store_unavailable");
  });
});

describe("settings: where the store lives", () => {
  const T = { file: "t.jwt", keys: "k.json", issuer: TOKENS.issuer, audience: TOKENS.audience };
  it("next to the decision ledger by default; plan.intentToken.replayStore overrides; none without either", () => {
    expect(replayStoreNextTo("/x/decisions.jsonl")).toBe("/x/decisions.jsonl.intent-used.json");
    expect(replayStorePathOf(parseConfig({ plan: { intentToken: T } }), { path: "/x/decisions.jsonl" })).toBe("/x/decisions.jsonl.intent-used.json");
    expect(replayStorePathOf(parseConfig({ plan: { intentToken: { ...T, replayStore: "/y/used.json" } } }), { path: "/x/decisions.jsonl" })).toBe("/y/used.json");
    expect(replayStorePathOf(parseConfig({ plan: { intentToken: T } }), undefined)).toBeUndefined();
    expect(replayStorePathOf(parseConfig({}), { path: "/x/decisions.jsonl" })).toBeUndefined();
    expect(() => parseConfig({ plan: { intentToken: { ...T, replayStore: "" } } })).toThrow();
  });
  it("loadConfig resolves replayStore next to burgee.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-replay-cfg-"));
    const cfgFile = join(dir, "burgee.json");
    writeFileSync(cfgFile, JSON.stringify({ plan: { intentToken: { ...T, replayStore: "state/used.json" } } }));
    expect(loadConfig(cfgFile).plan!.intentToken!.replayStore).toBe(join(dir, "state", "used.json"));
  });
});

const DIST = fileURLToPath(new URL("../dist/intent-replay.js", import.meta.url));
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe("across processes (the built files)", () => {
  it.runIf(existsSync(DIST))("burgee processes racing for one token: exactly one claims it", async () => {
    const file = freshStore();
    const id = "d".repeat(64);
    const racer = `const m = await import(${JSON.stringify("file://" + DIST)}); process.stdout.write(m.recordUse(process.argv[1], { id: process.argv[2], until: Number(process.argv[3]) }, { now: Number(process.argv[4]), lockWaitMs: 10000 }));`;
    const runs = Array.from({ length: FX.racers as number }, () => new Promise<string>((done, fail) => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", racer, file, id, String(SEC + 600), String(NOW)], { stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "";
      p.stdout.on("data", (d) => { out += d; });
      p.stderr.on("data", (d) => { err += d; });
      p.on("error", fail);
      p.on("close", (code) => (code === 0 ? done(out) : fail(new Error(err))));
    }));
    const outcomes = (await Promise.all(runs)).sort();
    expect(outcomes.filter((o) => o === "claimed")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "replayed")).toHaveLength(FX.racers - 1);
    expect(parseReplayStore(readFileSync(file, "utf8")).used).toEqual([{ id, until: SEC + 600 }]);
    expect(existsSync(replayLockOf(file))).toBe(false);
  }, 30_000);

  it.runIf(existsSync(CLI))("the command line tool: a token works for the first run and is refused as replayed on the second", async () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-replay-cli-"));
    const ledger = join(dir, "decisions.jsonl");
    /* The gate's own ledger key, made first, so the token can name it in cnf.jkt (proof of possession, the default). */
    const jkt = await jktOf(loadOrCreateKey(ledger + ".key").publicKey);
    const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
    const iat = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      iss: "https://issuer.test", sub: "u", aud: "burgee-test", iat, exp: iat + 600, jti: "replay-cli-1", client_id: "c", cnf: { jkt },
      intent: { intent_id: "m1", approval_context: "explicit_consent_ui" },
      authorization_details: [{ type: "urn:burgee:plan-action", commands: ["ls"], paths: ["./build/**"] }],
    }).setProtectedHeader({ alg: "EdDSA", typ: "intent+jwt", kid: "k1" }).sign(privateKey);
    writeFileSync(join(dir, "intent.jwt"), token);
    writeFileSync(join(dir, "keys.json"), JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "EdDSA", use: "sig" }] }));
    writeFileSync(join(dir, "burgee.json"), JSON.stringify({ selfCheck: false, plan: { intentToken: { file: "intent.jwt", keys: "keys.json", issuer: "https://issuer.test", audience: "burgee-test" } } }));
    const run = () => {
      const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
      delete env.BURGEE_QUIET;
      return spawnSync(process.execPath, [CLI, "--config", join(dir, "burgee.json"), "--ledger", ledger, "--", process.execPath, "-e", "process.exit(0)"], { cwd: dir, env, input: "", encoding: "utf8", timeout: 20_000 });
    };
    const first = run();
    expect(first.stderr).toContain("intent token verified");
    const second = run();
    expect(second.stderr).toContain("intent token refused (replayed)");
    const store = parseReplayStore(readFileSync(replayStoreNextTo(ledger), "utf8"));
    expect(store.used).toEqual([{ id: replayIdOf("https://issuer.test", "replay-cli-1"), until: iat + 600 }]);
    expect(readFileSync(replayStoreNextTo(ledger), "utf8")).not.toContain("replay-cli-1");
  }, 60_000);
});
