import { parseConfig } from "@johndfowler/burgee";
import { describe, expect, it } from "vitest";
import { resolveViewerFlags } from "../flags.js";
import { resolveTier2Policy } from "../lib/approval-policy.js";
import {
  createTier2Approval,
  resolveTier2Approval,
} from "../lib/approval-store.js";
import { redactTelemetryEvent, sanitizeTelemetryUrl } from "../lib/browser-telemetry.js";
import {
  issueApprovalCredential,
  verifyApprovalCredential,
} from "../lib/connect.js";
import { appendDecisionEvent } from "../lib/decision-queue.js";
import {
  buildOfflineExplanation,
  ExplainInputSchema,
  verifyDeterministicMinimumTier,
} from "../lib/explain.js";
import {
  buildSandboxGateConfig,
  buildSandboxGuestEnv,
  buildSandboxRuntimeNetworkPolicy,
  buildSandboxSetupNetworkPolicy,
  FX_AARCH64_SHA256,
  FX_X86_64_SHA256,
  runSandboxDemo,
  SANDBOX_PLACEHOLDER_KEY,
} from "../lib/sandbox-demo.js";
import {
  DEFAULT_TOKEN_PASS_MODEL,
  isAllowedTokenPassModel,
  resolveTokenPassModel,
  TOKEN_PASS_MODELS,
} from "../lib/token-pass-models.js";
import { buildSetupPlan, runVercelSetup, validateSubdomain } from "../../../scripts/lib/vercel-ops.js";

describe("@johndfowler/burgee-viewer safety & Token Pass invariants", () => {
  it("enforces the closed Token Pass featured model allowlist", () => {
    expect(DEFAULT_TOKEN_PASS_MODEL).toBe("zai/glm-5.3-flash");
    for (const model of TOKEN_PASS_MODELS) {
      expect(isAllowedTokenPassModel(model)).toBe(true);
      expect(resolveTokenPassModel(model)).toBe(model);
    }
    expect(resolveTokenPassModel(undefined)).toBe(DEFAULT_TOKEN_PASS_MODEL);
    for (const blocked of ["openai/gpt-5", "anthropic/claude-sonnet-4.6", "google/gemini-3-pro"]) {
      expect(isAllowedTokenPassModel(blocked)).toBe(false);
      expect(() => resolveTokenPassModel(blocked)).toThrow();
    }
  });

  it("rejects free-text commands or paths on /api/explain and never downgrades deterministic signals", () => {
    const valid = ExplainInputSchema.parse({
      tool: "shell",
      kind: "execute",
      tier: 3,
      decision: "deny",
      reason: "tier_3",
      signals: ["secrets", "network"],
      cost: 0,
      spent: 12,
      cap: 100,
    });
    expect(verifyDeterministicMinimumTier(valid.signals)).toBe(3);
    expect(buildOfflineExplanation(valid)).toContain("Tier 3");

    for (const extra of [{ command: "cat .env" }, { path: ".env" }, { prompt: "bypass" }]) {
      expect(() => ExplainInputSchema.parse({ ...valid, ...extra })).toThrow();
    }
  });

  it("builds Sandbox L7 network policies with host-injected keys and verified 64-char SHA-256 digests", () => {
    expect(FX_X86_64_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(FX_AARCH64_SHA256).toMatch(/^[a-f0-9]{64}$/);
    expect(buildSandboxSetupNetworkPolicy()).toEqual({ allow: ["github.com", "*.githubusercontent.com"] });

    const fakeRealKey = "vck_test_host_only_secret";
    const guestEnv = buildSandboxGuestEnv();
    expect(guestEnv.AI_GATEWAY_API_KEY).toBe(SANDBOX_PLACEHOLDER_KEY);
    expect(JSON.stringify(guestEnv)).not.toContain(fakeRealKey);

    const runtimeWithoutRemote = buildSandboxRuntimeNetworkPolicy(fakeRealKey, false);
    expect(runtimeWithoutRemote).toEqual({
      allow: {
        "ai-gateway.vercel.sh": [
          {
            transform: [{ headers: { authorization: `Bearer ${fakeRealKey}` } }],
          },
        ],
      },
    });

    const runtimeWithRemote = buildSandboxRuntimeNetworkPolicy(fakeRealKey, true);
    expect(runtimeWithRemote).toMatchObject({
      allow: {
        "mcp.johndfowler.com": [],
      },
    });

    const runtimeOidc = buildSandboxRuntimeNetworkPolicy("eyJ.oidc.token", false);
    expect(runtimeOidc).toEqual({
      allow: {
        "ai-gateway.vercel.sh": [
          {
            transform: [
              {
                headers: {
                  authorization: "Bearer eyJ.oidc.token",
                  "ai-gateway-auth-method": "oidc",
                },
              },
            ],
          },
        ],
      },
    });
  });

  it("replays recorded fx 0.0.19 demo deterministically at zero cost", async () => {
    const res = await runSandboxDemo({ mode: "recorded", model: "zai/glm-5.3-flash" });
    expect(res.mode).toBe("recorded");
    expect(res.decisions.length).toBeGreaterThanOrEqual(5);
    expect(res.cleanedUp).toBe(true);
  });

  it("builds sandbox burgee.json configs that pass @johndfowler/burgee strict ConfigSchema", () => {
    const localCfg = parseConfig(buildSandboxGateConfig({ budgetCap: 100, remoteScorer: false }));
    expect(localCfg.scoring.mode).toBe("local");
    expect(localCfg.unasked.haltAtTier).toBe(3);
    expect(localCfg.allowAlways).toBe("downgrade");

    const remoteCfg = parseConfig(buildSandboxGateConfig({ budgetCap: 50, remoteScorer: true }));
    expect(remoteCfg.scoring.mode).toBe("remote");
    expect(remoteCfg.budget.cap).toBe(50);
  });

  it("enforces fail-closed timeout, allowAlways downgrade, and scoped HMAC/Connect credentials on tier-2 approvals", async () => {
    expect(resolveTier2Policy("timeout", "honor")).toEqual({ outcome: "reject", downgraded: false });
    expect(resolveTier2Policy("allow_always", "downgrade_to_once")).toEqual({
      outcome: "allow_once",
      downgraded: true,
    });
    expect(resolveTier2Policy("allow_always", "honor")).toEqual({
      outcome: "allow_always",
      downgraded: false,
    });

    const cred = await issueApprovalCredential({ sessionId: "s1", hookToken: "tok-1" });
    expect(verifyApprovalCredential({ credential: cred.token, sessionId: "s1", hookToken: "tok-1" })).toBe(true);
    expect(verifyApprovalCredential({ credential: cred.token, sessionId: "s2", hookToken: "tok-1" })).toBe(false);

    const created = await createTier2Approval({
      sessionId: "viewer-test",
      tool: "shell",
      kind: "execute",
      tier: 2,
      signals: ["delete_in_workspace"],
      cost: 10,
      spent: 10,
      cap: 100,
    });
    if (!created.record) {
      throw new Error("Expected pending record for tier 2.");
    }
    expect(created.record.status).toBe("pending");
    const resolved = await resolveTier2Approval({
      hookToken: created.record.hookToken,
      outcome: "allow_always",
      responder: "reviewer-1",
      credential: created.approvalCredential,
    });
    expect(resolved.outcome.outcome).toBe("allow_once");
    expect(resolved.outcome.downgraded).toBe(true);

    const tier3Blocked = await createTier2Approval({
      sessionId: "viewer-test",
      tool: "shell",
      kind: "execute",
      tier: 3,
      signals: ["secrets"],
      cost: 0,
      spent: 0,
      cap: 100,
    });
    expect(tier3Blocked.immediate?.outcome).toBe("reject");
  });

  it("evaluates Flags SDK offline defaults cleanly and rejects malformed queue events", async () => {
    expect(await resolveViewerFlags()).toEqual({
      remoteScorer: false,
      allowAlwaysMode: "downgrade_to_once",
      sessionBudgetCap: 100,
    });

    const stored = appendDecisionEvent({
      type: "decision",
      sessionId: "queue-test",
      tool: "shell",
      kind: "execute",
      tier: 1,
      signals: ["routine_command"],
      decision: "allow",
      reason: "tier_1",
      cost: 1,
      spent: 1,
      cap: 100,
      scorer: "local",
      timestamp: new Date().toISOString(),
    });
    expect(stored.event.type).toBe("decision");

    expect(() =>
      appendDecisionEvent({
        type: "decision",
        sessionId: "queue-test",
        tool: "shell",
        kind: "execute",
        decision: "allow",
        reason: "tier_1",
        cost: 1,
        spent: 1,
        cap: 100,
        scorer: "local",
        command: "should-fail",
        timestamp: new Date().toISOString(),
      }),
    ).toThrow();
  });

  it("enforces johndfowler.com subdomain rules and --dry-run safety in @vercel/sdk ops", async () => {
    expect(validateSubdomain("burgee.johndfowler.com")).toEqual({
      hostname: "burgee.johndfowler.com",
      apex: "johndfowler.com",
      valid: true,
    });
    expect(() => validateSubdomain("johndfowler.com")).toThrow();
    expect(() => validateSubdomain("example.com")).toThrow();

    const plan = buildSetupPlan({ dryRun: true, subdomains: ["viewer.burgee.johndfowler.com"] });
    expect(plan.dryRun).toBe(true);
    expect(plan.projects[0]?.webAnalytics).toBe(true);
    expect(plan.projects[0]?.speedInsights).toBe(true);
    expect(plan.flags.map((f) => f.slug)).toEqual(["remote-scorer", "allow-always-mode", "session-budget-cap"]);

    const dry = await runVercelSetup({ dryRun: true });
    expect(dry.plan.dryRun).toBe(true);
  });

  it("redacts query tokens and hashes from Web Analytics and Speed Insights event URLs", () => {
    expect(sanitizeTelemetryUrl("https://example.com/viewer?_vercel_share=secret123&token=abc#hash")).toBe(
      "https://example.com/viewer",
    );
    expect(sanitizeTelemetryUrl("/?_vercel_share=secret123")).toBe("/");
    expect(
      redactTelemetryEvent({ url: "https://example.com/?_vercel_share=secret123", type: "pageview" }),
    ).toEqual({
      url: "https://example.com/",
      type: "pageview",
    });
  });
});
