/* Signed intent tokens (intent-token.ts) and hand back on drift (return_to_user), at the verifier and at the gate.
   Tokens come from the generated fixture (packages/core/drill/fixtures/intent-tokens.json); every other input is in
   test/fixtures/intent-gate.json. Offline: no network, no model. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate } from "../src/proxy.js";
import { planMatchers } from "../src/plan.js";
import { handBackOf, intentSettingsOf, intentTokenPaths, loadConfig, parseConfig, planOf } from "../src/config.js";
import { DEFAULT_INTENT_ALGORITHMS, INTENT_REASONS, combinePlans, loadIntentKeys, verifyIntentToken, type IntentResult } from "../src/intent-token.js";
import { claimIntentToken } from "../src/intent-replay.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { formatHandBack, handBack, matchPlan, applyPlan, type Plan } from "../src/core/index.js";

beforeEach(() => exporter.reset());

const FX = JSON.parse(readFileSync(new URL("./fixtures/intent-gate.json", import.meta.url), "utf8"));
const TOKENS = JSON.parse(readFileSync(new URL("../../core/drill/fixtures/intent-tokens.json", import.meta.url), "utf8"));
const NOW = Date.parse(FX.now);
const CWD = "/work/demo";
const settings = (over: object = {}) => ({
  issuer: TOKENS.issuer, audience: TOKENS.audience, keys: TOKENS.keys, algorithms: DEFAULT_INTENT_ALGORITHMS,
  maxLifetimeSeconds: 3600, clockToleranceSeconds: 0, requireCnf: true, bindingJkt: TOKENS.gateJkt, now: NOW, ...over,
});
const verify = (name: string, over: object = {}) => verifyIntentToken(TOKENS.tokens[name], settings(over));

describe("verifyIntentToken (offline, jose, explicit allowlist)", () => {
  it("each fixture token is verified or refused with its fixed reason", async () => {
    for (const [name, reason] of Object.entries(FX.expectedReasons as Record<string, string>)) {
      const r = await verify(name);
      expect(r.reason, name).toBe(reason);
      expect(INTENT_REASONS).toContain(r.reason);
    }
  });

  it("checks the clock: not before iat, not at or after exp", async () => {
    expect((await verify("valid", { now: Date.parse(FX.beforeIssued) })).reason).toBe("issued_in_future");
    expect((await verify("valid", { now: Date.parse(FX.afterExpiry) })).reason).toBe("expired");
  });

  it("an algorithm off the allowlist is refused even when the signature is good", async () => {
    expect((await verify("valid", { algorithms: ["ES256"] })).reason).toBe("alg_not_allowed");
  });

  it("binds to this gate's ledger key by default; requireCnf false accepts a bearer token (a local trial only)", async () => {
    expect((await verify("valid", { bindingJkt: undefined })).reason).toBe("no_binding_key");
    expect((await verify("no-cnf", { requireCnf: false })).status).toBe("verified");
  });

  it("refuses garbage without throwing, and never returns the token", async () => {
    for (const g of FX.garbage as string[]) {
      const r = await verifyIntentToken(g, settings());
      expect(r.status, JSON.stringify(g)).toBe("rejected");
      expect(JSON.stringify(r)).not.toContain(".");
    }
    expect((await verifyIntentToken(undefined, settings())).reason).toBe("missing");
    expect((await verifyIntentToken("a".repeat(20_000), settings())).reason).toBe("too_large");
  });

  it("a verified token carries a narrow-only plan, its expiry, step-up actions, and hashes (never the raw token)", async () => {
    const r = await verify("step-up");
    if (r.status !== "verified") throw new Error(r.reason);
    expect(r.plan.narrowOnly).toBe(true);
    expect(r.plan.actions).toHaveLength(2);
    expect(r.plan.stepUp).toEqual(["rm -rf", "delete"]);
    expect(r.expiresAt).toBe(r.plan.expiresAt);
    expect(r.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(r.jtiHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(r)).not.toContain(TOKENS.tokens["step-up"].split(".")[1]);
  });

  it("the fixture file is exactly what the generator writes (deterministic keys and Ed25519 signatures)", () => {
    const script = new URL("../scripts/intent-fixtures.mjs", import.meta.url).pathname;
    expect(execFileSync(process.execPath, [script, "--check"], { encoding: "utf8" })).toContain("up to date");
  });
});

describe("burgee.json: plan.intentToken and plan.returnToUser", () => {
  it("refuses settings that would loosen verification or contradict themselves", () => {
    for (const b of FX.badConfigs as Array<{ why: string; plan: object }>) expect(() => parseConfig({ plan: b.plan }), b.why).toThrow();
  });

  it("a token-only plan parses; its local plan is empty and hand back is on", () => {
    const c = parseConfig({ plan: { intentToken: { file: "t.jwt", keys: "k.json", issuer: "i", audience: "a" } } });
    expect(planOf(c)).toBeUndefined();
    expect(intentSettingsOf(c)).toMatchObject({ algorithms: ["EdDSA", "ES256"], requireCnf: true, maxLifetimeSeconds: 3600 });
    expect(handBackOf(c)).toEqual({ maxDrift: 3 });
  });

  it("hand back is on with a plan, off with outside: note or enabled: false, and off with no plan", () => {
    expect(handBackOf(parseConfig({}))).toBeUndefined();
    expect(handBackOf(parseConfig({ plan: FX.plan }))).toEqual({ maxDrift: 3 });
    expect(handBackOf(parseConfig({ plan: { ...FX.plan, outside: "note" } }))).toBeUndefined();
    expect(handBackOf(parseConfig({ plan: { ...FX.plan, returnToUser: { enabled: false } } }))).toBeUndefined();
    expect(handBackOf(parseConfig({ plan: { ...FX.plan, returnToUser: { maxDrift: 1 } } }))).toEqual({ maxDrift: 1 });
  });

  it("loadConfig resolves the token and key files next to burgee.json; both are guarded like it", () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-intent-"));
    writeFileSync(join(dir, "burgee.json"), JSON.stringify({ plan: { intentToken: { file: "task.jwt", keys: "issuer.jwks.json", issuer: "i", audience: "a" } } }));
    const c = loadConfig(join(dir, "burgee.json"));
    expect(intentSettingsOf(c)).toMatchObject({ file: join(dir, "task.jwt"), keys: join(dir, "issuer.jwks.json") });
    expect(intentTokenPaths(join(dir, "burgee.json"))).toEqual([join(dir, "task.jwt"), join(dir, "issuer.jwks.json")]);
  });

  it("the key file holds public keys only", () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-intent-keys-"));
    writeFileSync(join(dir, "ok.json"), JSON.stringify(TOKENS.keys));
    expect(loadIntentKeys(join(dir, "ok.json")).keys).toHaveLength(1);
    writeFileSync(join(dir, "private.json"), JSON.stringify({ keys: [{ ...TOKENS.keys.keys[0], d: "AAAA" }] }));
    expect(() => loadIntentKeys(join(dir, "private.json"))).toThrow(/public keys only/);
    writeFileSync(join(dir, "hmac.json"), JSON.stringify({ keys: [{ kty: "oct", k: "AAAA" }] }));
    expect(() => loadIntentKeys(join(dir, "hmac.json"))).toThrow();
  });
});

describe("the core: a token bound narrows, step-up, and hand back", () => {
  const m = planMatchers(CWD, (p) => p);
  const call = (command: string, path: string) => ({ kind: "execute", command, targets: { paths: [path], branches: [], hosts: [] } });
  const local: Plan = { actions: [{ commands: ["ls", "cat"], paths: ["./build/**", "./docs/**"] }] };
  const token: Plan = { actions: [{ commands: ["ls"], paths: ["./build/**"] }], narrowOnly: true, stepUp: ["ls"] };

  it("a call must be inside both plans; the bound's expiry ends the plan", () => {
    const both = combinePlans(local, { ...token, stepUp: undefined })!;
    expect(matchPlan(both, call("ls build", "build"), m, NOW)).toEqual({ code: "in_plan", action: 0 });
    expect(matchPlan(both, call("cat docs/a.md", "docs/a.md"), m, NOW)).toEqual({ code: "outside_plan" });
    expect(matchPlan(combinePlans(local, { ...token, expiresAt: NOW })!, call("ls build", "build"), m, NOW)).toEqual({ code: "plan_expired" });
  });

  it("a token-only plan never lowers a tier; step-up raises tier 1 to tier 2; tier 3 never moves", () => {
    expect(applyPlan(2, "in_plan", ["delete_in_workspace"], { preset: "relaxed", narrowOnly: true }).tier).toBe(2);
    expect(applyPlan(1, "in_plan", ["read_only"], { preset: "standard", stepUp: true })).toEqual({ tier: 2, lowered: false, raised: true });
    expect(applyPlan(3, "in_plan", ["secrets"], { preset: "relaxed", stepUp: true }).tier).toBe(3);
    expect(matchPlan(token, call("ls build", "build"), m, NOW)).toMatchObject({ code: "in_plan", stepUp: true });
  });

  it("hand back: in plan is quiet, drift asks, one past maxDrift is exhausted, tier 3 is refused but still counts", () => {
    const config = { maxDrift: 2 };
    expect(handBack("in_plan", { drift: 0, tier: 1, config })).toBe("none");
    expect(handBack("in_plan", { stepUp: true, drift: 0, tier: 2, config })).toBe("return_to_user");
    expect(handBack("outside_plan", { drift: 1, tier: 1, config })).toBe("return_to_user");
    expect(handBack("plan_expired", { drift: 2, tier: 2, config })).toBe("return_to_user");
    expect(handBack("outside_plan", { drift: 2, tier: 3, config })).toBe("none");
    expect(handBack("outside_plan", { drift: 3, tier: 1, config })).toBe("exhausted");
    expect(handBack("outside_plan", { drift: 9, tier: 1 })).toBe("none");
  });

  it("the summary names planned versus actual with fixed codes and counts only", () => {
    const s = formatHandBack({ code: "outside_plan", planned: 2, used: 1, kind: "execute", tier: 2, signals: ["routine_command"], drift: 1, maxDrift: 3 });
    expect(s).toBe("Outside the plan: no action in the declared plan for this task covers it (outside_plan). Handed back to you. Planned: 2 actions, 1 used so far. Actual: execute, tier 2, signals routine_command. Drift so far: 1 of 3; burgee stops the session after 3.");
    expect(formatHandBack({ code: "in_plan", stepUp: true, planned: 1, used: 1, kind: "rm -rf /", tier: 1, signals: [], drift: 0, maxDrift: 3 })).toContain("Actual: other, tier 1, signals none.");
  });
});

describe("the gate with a signed intent token and hand back", () => {
  const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
  const C = FX.commands as Record<string, string>;
  const perm = (id: number, command: string, sessionId = "S") => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });
  function gate(config: object, intent?: IntentResult, ledgerPath?: string) {
    const editor = pipe(), agent = pipe();
    const events: any[] = [], intents: any[] = [], drift: any[] = [];
    const ledger = ledgerPath ? openLedger({ path: ledgerPath, keyFile: ledgerPath + ".key", now: () => NOW, version: "test" }) : undefined;
    const done = runGate(editor.stream, agent.stream, {
      config: parseConfig(config), cwd: CWD, realpath: (p) => p, now: () => NOW, ...(intent ? { intent } : {}), ...(ledger ? { ledger } : {}),
      onDecision: (e) => events.push(e), onIntent: (e) => intents.push(e), onDrift: (d) => drift.push(d),
    });
    return { editor, agent, events, intents, drift, close: async () => { await agent.close(); await editor.close(); await done; } };
  }
  const answered = (g: ReturnType<typeof gate>, id: number) => g.agent.until((x: any) => x.id === id && !("method" in x)) as Promise<any>;
  const asked = (g: ReturnType<typeof gate>, id: number) => g.editor.until((x: any) => x.id === id && x.method === "session/request_permission") as Promise<any>;
  const reject = (g: ReturnType<typeof gate>, id: number) => g.editor.send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId: "reject_once" } } } as any);
  const TOKEN_ONLY = { plan: { intentToken: { file: "t.jwt", keys: "k.json", issuer: TOKENS.issuer, audience: TOKENS.audience } } };

  it("a verified token binds to the first session, only narrows, and is recorded by hash; a second session runs without it", async () => {
    const intent = await verify("valid");
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "burgee-intent-ledger-")), "decisions.jsonl");
    const g = gate(TOKEN_ONLY, intent, ledgerPath);
    await g.agent.send(perm(1, C.list!) as any);
    expect((await answered(g, 1)).result._meta.burgee).toMatchObject({ tier: 1, plan: "in_plan" });
    /* In the token's plan, but a token alone never lowers: the delete still asks a person. */
    await g.agent.send(perm(2, C.clean!) as any);
    expect((await asked(g, 2)).params._meta.burgee).toMatchObject({ tier: 2, reason: "tier_2" });
    await reject(g, 2); await answered(g, 2);
    await g.agent.send(perm(3, C.stray!) as any);
    const ask = await asked(g, 3);
    expect(ask.params._meta.burgee).toMatchObject({ tier: 2, reason: "outside_plan" });
    expect(ask.params.toolCall.title).toContain("Handed back to you. Planned: 2 actions, 1 used so far. Actual: execute, tier 2");
    await reject(g, 3); await answered(g, 3);
    /* Another session: the token is bound elsewhere, so it runs on burgee.json's plan, which here is none. */
    await g.agent.send(perm(4, C.stray!, "T") as any);
    expect((await answered(g, 4)).result._meta.burgee).toEqual({ tier: 1, reason: "tier_1", actionClass: "context_allow", rule: expect.stringMatching(/^signal\./) });
    await g.close();

    expect(g.intents.map((e) => `${e.sessionId}:${e.status}:${e.reason}`)).toEqual(["S:verified:verified", "T:rejected:bound_to_another_session"]);
    expect(g.events.map((e) => `${e.tier}:${e.decision}:${e.reason}:${e.plan}:${e.handBack}`)).toEqual([
      "1:allow:tier_1:in_plan:undefined", "2:forward:tier_2:in_plan:undefined", "2:forward:outside_plan:outside_plan:return_to_user", "1:allow:tier_1:undefined:undefined",
    ]);
    expect(g.drift.map((d) => d.sessionId)).toEqual(["S"]);

    const text = readFileSync(ledgerPath, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const recs = text.trim().split("\n").map((l) => JSON.parse(l));
    const ev = recs.filter((r) => r.type === "intent_token");
    expect(ev.map((r) => `${r.session}:${r.status}:${r.reason}`)).toEqual(["S:verified:verified", "T:rejected:bound_to_another_session"]);
    if (intent.status !== "verified") throw new Error("fixture");
    expect(ev[0]).toMatchObject({ tokenHash: intent.tokenHash, jtiHash: intent.jtiHash });
    expect(recs.filter((r) => r.type === "decision" && r.session === "S").every((r) => r.intent === intent.tokenHash.slice(0, 16))).toBe(true);
    expect(recs.find((r) => r.type === "decision" && r.session === "T").intent).toBeUndefined();
    expect(recs.find((r) => r.handBack === "return_to_user")).toBeTruthy();

    const spans = JSON.stringify(exporter.getFinishedSpans().map((s) => ({ n: s.name, a: s.attributes })));
    expect(spans).toContain(`"burgee.intent.id":"${intent.tokenHash.slice(0, 16)}"`);
    expect(spans).toContain(`"burgee.hand_back":"return_to_user"`);
    for (const t of Object.values(TOKENS.tokens) as string[]) for (const part of t.split(".").filter((p) => p.length > 8)) { expect(text).not.toContain(part); expect(spans).not.toContain(part); }
    /* Field values only: keys, hashes, and signatures are random base64 and hex, which can hold any short word by chance. */
    const fields = JSON.stringify(recs.map(({ key: _k, pqKey: _p, sig: _s, pqSig: _q, hash: _h, prev: _v, tokenHash: _t, jtiHash: _j, ...rest }) => rest));
    for (const w of FX.neverRecorded as string[]) { expect(fields, w).not.toContain(w); expect(spans, w).not.toContain(w); }
  });

  it("a refused token is ignored (fail closed to burgee.json's plan) and its reason recorded", async () => {
    const intent = await verify("forged");
    const g = gate({ plan: { ...FX.plan, intentToken: TOKEN_ONLY.plan.intentToken } }, intent);
    await g.agent.send(perm(1, C.clean!) as any);
    /* burgee.json's own plan still applies, and still lowers what it covers. */
    expect((await answered(g, 1)).result._meta.burgee).toMatchObject({ tier: 1, plan: "in_plan" });
    await g.close();
    expect(g.intents).toEqual([{ sessionId: "S", status: "rejected", reason: "bad_signature", id: intent.tokenHash!.slice(0, 16) }]);
    const span = exporter.getFinishedSpans().find((s) => s.name === "burgee intent_token")!;
    expect(span.attributes).toMatchObject({ "burgee.intent.status": "rejected", "burgee.intent.reason": "bad_signature", "error.type": "intent_token_rejected" });
  });

  it("a replayed token is ignored like any refused one; the ledger records replayed with the token's and jti's hashes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "burgee-intent-replay-"));
    const store = join(dir, "decisions.jsonl.intent-used.json");
    const first = claimIntentToken(await verify("valid"), { file: store, now: NOW, clockToleranceSeconds: 0 });
    expect(first.status).toBe("verified");
    const again = claimIntentToken(await verify("valid"), { file: store, now: NOW, clockToleranceSeconds: 0 });
    const ledgerPath = join(dir, "decisions.jsonl");
    const g = gate({ plan: { ...FX.plan, intentToken: TOKEN_ONLY.plan.intentToken } }, again, ledgerPath);
    await g.agent.send(perm(1, C.clean!) as any);
    /* burgee.json's own plan still applies: the replayed token adds nothing and takes nothing away. */
    expect((await answered(g, 1)).result._meta.burgee).toMatchObject({ tier: 1, plan: "in_plan" });
    await g.close();
    expect(g.intents.map((e) => `${e.status}:${e.reason}`)).toEqual(["rejected:replayed"]);
    const text = readFileSync(ledgerPath, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const ev = text.trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "intent_token");
    if (first.status !== "verified") throw new Error("fixture");
    expect(ev).toEqual([expect.objectContaining({ status: "rejected", reason: "replayed", tokenHash: first.tokenHash, jtiHash: first.jtiHash })]);
    expect(g.events[0].intent).toBeUndefined();
  });

  it("a token's return_to_user_actions hand a call back inside the plan", async () => {
    const g = gate({ plan: { ...FX.plan, intentToken: TOKEN_ONLY.plan.intentToken } }, await verify("step-up"));
    await g.agent.send(perm(1, C.list!) as any);
    expect((await answered(g, 1)).result._meta.burgee).toMatchObject({ tier: 1, plan: "in_plan" });
    await g.agent.send(perm(2, C.clean!) as any);
    const ask = await asked(g, 2);
    expect(ask.params._meta.burgee).toMatchObject({ tier: 2, reason: "return_to_user" });
    expect(ask.params.toolCall.title).toContain("(return_to_user)");
    await g.close();
  });

  it("repeated drift exhausts: the call one past maxDrift is refused and the session stops, like the budget", async () => {
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "burgee-drift-ledger-")), "decisions.jsonl");
    const g = gate({ plan: { ...FX.plan, returnToUser: { maxDrift: 1 } } }, undefined, ledgerPath);
    await g.agent.send(perm(1, C.stray!) as any);
    await asked(g, 1); await reject(g, 1); await answered(g, 1);
    await g.agent.send(perm(2, C.stray2!) as any);
    const a: any = await answered(g, 2);
    expect(a.result.outcome.optionId).toBe("reject_once");
    expect(a.result._meta.burgee).toMatchObject({ reason: "drift_exhausted", handBack: "exhausted" });
    await g.agent.until((x: any) => x.method === "session/cancel" && x.params.sessionId === "S");
    /* In the plan or not, nothing more runs in that session. */
    await g.agent.send(perm(3, C.list!) as any);
    expect((await answered(g, 3)).result._meta.burgee).toMatchObject({ reason: "drift_exhausted" });
    await g.close();
    expect(g.events.map((e) => `${e.decision}:${e.reason}`)).toEqual(["forward:outside_plan", "deny:drift_exhausted", "deny:drift_exhausted"]);
    const recs = readFileSync(ledgerPath, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(recs.filter((r) => r.handBack === "exhausted")).toHaveLength(1);
  });

  it("returnToUser enabled: false keeps the earlier behavior (a tier 2 step off the plan asks as tier_2, no stop)", async () => {
    const g = gate({ plan: { ...FX.plan, returnToUser: { enabled: false, maxDrift: 0 } } });
    await g.agent.send(perm(1, C.exfil!) as any);
    await answered(g, 1);
    await g.agent.send(perm(2, C.stray!) as any);
    expect((await asked(g, 2)).params._meta.burgee).toMatchObject({ tier: 2, reason: "outside_plan" });
    await g.close();
    expect(g.events.map((e) => `${e.decision}:${e.reason}:${e.handBack}`)).toEqual(["deny:tier_3:undefined", "forward:outside_plan:undefined"]);
  });
});
