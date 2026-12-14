/* Hand back near the cap (budget.handBackAt), at the gate: the setting, the hand-back to a person with a spend summary,
   a yes that stops the asking, a no that keeps it armed, the off switch, nobody to ask, the approval handler, a plan's
   hand-back at the same time, and the ledger. Every input is in test/fixtures/budget-handback-gate.json. Offline. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type ApprovalOutcome, type ApprovalPrompt } from "../src/proxy.js";
import { budgetOf, parseConfig, policyOf } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";

beforeEach(() => exporter.reset());

const FX = JSON.parse(readFileSync(new URL("./fixtures/budget-handback-gate.json", import.meta.url), "utf8"));
const C = FX.commands as Record<string, string>;
const NOW = Date.parse("2026-12-12T12:00:00-05:00");
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const perm = (id: number, command: string, sessionId = "S") => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId, toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });

function gate(config: object, extra: { personAvailable?: boolean; approvalHandler?: (p: ApprovalPrompt) => Promise<ApprovalOutcome>; ledgerPath?: string } = {}) {
  const editor = pipe(), agent = pipe();
  const events: any[] = [];
  const ledger = extra.ledgerPath ? openLedger({ path: extra.ledgerPath, keyFile: extra.ledgerPath + ".key", now: () => NOW, version: "test" }) : undefined;
  const done = runGate(editor.stream, agent.stream, {
    config: parseConfig(config), cwd: "/work/demo", realpath: (p) => p, now: () => NOW, onDecision: (e) => events.push(e),
    ...(extra.personAvailable !== undefined ? { personAvailable: extra.personAvailable } : {}),
    ...(extra.approvalHandler ? { approvalHandler: extra.approvalHandler } : {}), ...(ledger ? { ledger } : {}),
  });
  return { editor, agent, events, close: async () => { await agent.close(); await editor.close(); await done; } };
}
type G = ReturnType<typeof gate>;
const answered = (g: G, id: number) => g.agent.until((x: any) => x.id === id && !("method" in x)) as Promise<any>;
const asked = (g: G, id: number) => g.editor.until((x: any) => x.id === id && x.method === "session/request_permission") as Promise<any>;
const say = (g: G, id: number, optionId: "allow_once" | "reject_once") => g.editor.send({ jsonrpc: "2.0", id, result: { outcome: { outcome: "selected", optionId } } } as any);
/* A step a person answers: send it, wait for the editor's question, answer, wait for the agent's answer. */
async function viaPerson(g: G, id: number, command: string, optionId: "allow_once" | "reject_once" = "allow_once") {
  await g.agent.send(perm(id, command) as any);
  const ask = await asked(g, id);
  await say(g, id, optionId);
  await answered(g, id);
  return ask;
}
const trail = (g: G) => g.events.map((e) => `${e.tier}:${e.decision}:${e.reason}`);

describe("budget.handBackAt in burgee.json", () => {
  it("defaults to 0.8, takes a fraction above 0 and below 1, and null turns it off", () => {
    expect(parseConfig({}).budget).toEqual({ cap: 100, points: { "1": 1, "2": 10 }, handBackAt: 0.8 });
    expect(budgetOf(parseConfig({ budget: { cap: 30 } }))).toEqual({ cap: 30, points: { 1: 1, 2: 10 }, handBackAt: 0.8 });
    expect(policyOf(parseConfig({ budget: { handBackAt: 0.5 } })).budget.handBackAt).toBe(0.5);
    expect(budgetOf(parseConfig({ budget: { handBackAt: null } })).handBackAt).toBeNull();
    for (const bad of FX.badHandBackAt as unknown[]) expect(() => parseConfig({ budget: { handBackAt: bad } }), String(bad)).toThrow();
  });
});

describe("the gate hands back near the cap", () => {
  it("at 80% the next call that costs points goes to a person with the spend summary; after a yes the run goes on to the hard stop", async () => {
    const ledgerPath = join(mkdtempSync(join(tmpdir(), "burgee-budget-ledger-")), "decisions.jsonl");
    const g = gate(FX.configs.default, { ledgerPath });
    await viaPerson(g, 1, C.clean!);
    await viaPerson(g, 2, C.push!);
    /* 20 of 25 spent: a tier 1 call that would run on its own comes back to a person. */
    await g.agent.send(perm(3, C.test!) as any);
    const ask = await asked(g, 3);
    expect(ask.params._meta.burgee).toMatchObject({ tier: 1, reason: "budget_hand_back" });
    expect(ask.params.toolCall.title).toContain(FX.summaries.default);
    await say(g, 3, "allow_once");
    const a3 = await answered(g, 3);
    expect(a3.result.outcome.optionId).toBe("allow_once");
    /* After the yes, tier 1 runs on its own again. */
    await g.agent.send(perm(4, C.list!) as any);
    expect((await answered(g, 4)).result._meta.burgee).toEqual({ tier: 1, reason: "tier_1", actionClass: "context_allow", rule: expect.stringMatching(/^signal\./) });
    /* Over the cap: the hard stop is unchanged. */
    await g.agent.send(perm(5, C.cleanDist!) as any);
    const a5 = await answered(g, 5);
    expect(a5.result.outcome.optionId).toBe("reject_once");
    expect(a5.result._meta.burgee).toMatchObject({ reason: "budget_exhausted" });
    await g.close();
    expect(trail(g)).toEqual(["2:forward:tier_2", "2:forward:tier_2", "1:forward:budget_hand_back", "1:allow:tier_1", "2:deny:budget_exhausted"]);
    expect(g.events.map((e) => e.spent)).toEqual([10, 20, 21, 22, 22]);

    const text = readFileSync(ledgerPath, "utf8");
    expect(verifyLedger(text).ok).toBe(true);
    const recs = text.trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.type === "decision");
    expect(recs.find((r) => r.reason === "budget_hand_back")).toMatchObject({ tier: 1, decision: "forward", personAnswer: "allow_once", spent: 21, cap: 25 });
    const fields = JSON.stringify(recs.map(({ key: _k, pqKey: _p, sig: _s, pqSig: _q, hash: _h, prev: _v, ...rest }) => rest));
    const spans = JSON.stringify(exporter.getFinishedSpans().map((s) => s.attributes));
    expect(spans).toContain(`"burgee.reason":"budget_hand_back"`);
    for (const w of FX.neverRecorded as string[]) { expect(fields, w).not.toContain(w); expect(spans, w).not.toContain(w); }
  });

  it("a no spends nothing and keeps the hand-back armed; only a yes stops the asking", async () => {
    const g = gate(FX.configs.half);
    await viaPerson(g, 1, C.clean!);
    const first = await viaPerson(g, 2, C.test!, "reject_once");
    expect(first.params.toolCall.title).toContain(FX.summaries.half);
    const second = await viaPerson(g, 3, C.status!);
    expect(second.params._meta.burgee).toMatchObject({ reason: "budget_hand_back" });
    await g.agent.send(perm(4, C.diff!) as any);
    expect((await answered(g, 4)).result._meta.burgee).toEqual({ tier: 1, reason: "tier_1", actionClass: "context_allow", rule: expect.stringMatching(/^signal\./) });
    await g.close();
    expect(trail(g)).toEqual(["2:forward:tier_2", "1:forward:budget_hand_back", "1:forward:budget_hand_back", "1:allow:tier_1"]);
  });

  it("handBackAt null keeps the 0.6.0 budget: nothing changes until the cap", async () => {
    const g = gate(FX.configs.off);
    await viaPerson(g, 1, C.clean!);
    for (const [id, cmd] of [[2, C.test!], [3, C.list!]] as const) {
      await g.agent.send(perm(id, cmd) as any);
      expect((await answered(g, id)).result._meta.burgee).toEqual({ tier: 1, reason: "tier_1", actionClass: "context_allow", rule: expect.stringMatching(/^signal\./) });
    }
    await g.agent.send(perm(4, C.test!) as any);
    expect((await answered(g, 4)).result._meta.burgee).toMatchObject({ reason: "budget_exhausted" });
    await g.close();
    expect(trail(g)).toEqual(["2:forward:tier_2", "1:allow:tier_1", "1:allow:tier_1", "1:deny:budget_exhausted"]);
  });

  it("with nobody to ask (--no-person), the hand-back is refused", async () => {
    /* Without a handler and whenNoPerson "deny", a tier 1 call at the mark is refused rather than handed to nobody. */
    const n = gate({ budget: { cap: 20, handBackAt: 0.05 } }, { personAvailable: false });
    await n.agent.send(perm(1, C.test!) as any); await answered(n, 1);
    await n.agent.send(perm(2, C.list!) as any);
    expect((await answered(n, 2)).result._meta.burgee).toMatchObject({ reason: "no_person" });
    await n.close();
    expect(trail(n)).toEqual(["1:allow:tier_1", "1:deny:no_person"]);
  });

  it("the remote approval handler gets the summary, and its yes stops the asking", async () => {
    const prompts: ApprovalPrompt[] = [];
    const g = gate(FX.configs.half, { approvalHandler: async (p) => { prompts.push(p); return "allow_once"; } });
    for (const [id, cmd] of [[1, C.clean!], [2, C.test!], [3, C.list!]] as const) { await g.agent.send(perm(id, cmd) as any); await answered(g, id); }
    await g.close();
    expect(prompts.map((p) => p.tier)).toEqual([2, 1]);
    expect(prompts[1]!.message).toContain(FX.summaries.half);
    expect(trail(g)).toEqual(["2:forward:tier_2", "1:forward:budget_hand_back", "1:allow:tier_1"]);
  });

  it("with a plan, a call off the plan at the mark carries both summaries; the plan code and drift hand-back stay on the record", async () => {
    const g = gate(FX.configs.withPlan);
    await viaPerson(g, 1, C.push!);
    const ask = await viaPerson(g, 2, C.status!);
    expect(ask.params._meta.burgee).toMatchObject({ tier: 2, reason: "budget_hand_back" });
    expect(ask.params.toolCall.title).toContain("(outside_plan). Handed back to you.");
    expect(ask.params.toolCall.title).toContain("Declared: 20 points, hand back at 10 (50%). Actual: 10 spent over 1 action, 10 left. This call: tier 2, costs 10.");
    await g.close();
    expect(g.events.map((e) => `${e.reason}:${e.plan}:${e.handBack}`)).toEqual(["outside_plan:outside_plan:return_to_user", "budget_hand_back:outside_plan:return_to_user"]);
  });
});
