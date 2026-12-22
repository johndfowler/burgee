/* #242: on the remote approval path, the decision record names which reviewer credential answered, as a 16-hex label
   (never a name), next to approver "reviewer". Editor answers keep approver "person" and no reviewer label. Old ledgers
   verify unchanged, and a record with the label verifies like any other version 3 record. Offline. */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type ApprovalOutcome } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger, type LedgerDecision } from "../src/ledger.js";
import { remoteApprovalHandler } from "../src/event-sink.js";

beforeEach(() => exporter.reset());
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const perm = (id: number, command: string) => ({ jsonrpc: "2.0", id, method: "session/request_permission", params: { sessionId: "S", toolCall: { toolCallId: `c${id}`, kind: "execute", name: "shell", title: command, rawInput: { command } }, options: OPTS } });
const tmp = () => join(mkdtempSync(join(tmpdir(), "burgee-reviewer-")), "d.jsonl");
const recs = (p: string) => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
const LABEL = "0123456789abcdef";
const d: LedgerDecision = { session: "s", tool: "shell", kind: "execute", tier: 2, signals: [], attack: [], decision: "forward", reason: "tier_2", cost: 10, spent: 10, cap: 100, scorer: "local", personAnswer: "allow_once" };
const prompt = { sessionId: "s", tool: "shell", kind: "execute", tier: 2 as const, signals: [], cost: 10, spent: 10, cap: 100 };

async function gateWith(handler: (p: unknown) => Promise<ApprovalOutcome | { outcome: ApprovalOutcome; reviewer?: string }>) {
  const path = tmp();
  const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test" });
  const editor = pipe(), agent = pipe();
  const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), personAvailable: false, cwd: "/work/demo", realpath: (p) => p, ledger, approvalHandler: handler });
  await agent.send(perm(1, "rm -rf build") as any);
  const a: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
  await agent.close(); await editor.close(); await done;
  return { path, answer: a.result.outcome.optionId as string };
}

describe("the ledger writes the reviewer label", () => {
  it("a reviewer's answer with a label: approver reviewer and the 16-hex label; the ledger verifies", async () => {
    const { path, answer } = await gateWith(async () => ({ outcome: "allow_once", reviewer: LABEL }));
    expect(answer).toBe("allow_once");
    const dec = recs(path).filter((x) => x.type === "decision");
    expect(dec).toHaveLength(1);
    expect(dec[0]).toMatchObject({ v: 3, approver: "reviewer", reviewer: LABEL, personAnswer: "allow_once" });
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });
  it("a refusal names the reviewer too", async () => {
    const { path, answer } = await gateWith(async () => ({ outcome: "reject", reviewer: LABEL }));
    expect(answer).toBe("reject_once");
    expect(recs(path).find((x) => x.type === "decision")).toMatchObject({ approver: "reviewer", reviewer: LABEL, personAnswer: "reject" });
  });
  it("a bare outcome (handlers written before #242) still works and records no label", async () => {
    const { path } = await gateWith(async () => "allow_once");
    const dec = recs(path).find((x) => x.type === "decision")!;
    expect(dec.approver).toBe("reviewer");
    expect("reviewer" in dec).toBe(false);
  });
  it.each([["a name", "alice@example.com"], ["too long", LABEL + "00"], ["upper case", "0123456789ABCDEF"], ["a number", 42]])("drops a label that is %s", async (_n, bad) => {
    const { path } = await gateWith(async () => ({ outcome: "allow_once", reviewer: bad as string }));
    const dec = recs(path).find((x) => x.type === "decision")!;
    expect("reviewer" in dec).toBe(false);
    expect(readFileSync(path, "utf8")).not.toContain("alice");
  });
  it("an answer object with no valid outcome is a rejection (fail closed)", async () => {
    const { answer } = await gateWith(async () => ({ outcome: "maybe" as ApprovalOutcome, reviewer: LABEL }));
    expect(answer).toBe("reject_once");
  });
  it("the ledger itself refuses a label on a decision that was not a reviewer's", () => {
    const p = tmp();
    const l = openLedger({ path: p, keyFile: p + ".key" });
    l.append({ ...d, approver: "person", reviewer: LABEL });
    l.append({ ...d, approver: "gate", reviewer: LABEL });
    l.append({ ...d, approver: "reviewer", reviewer: "not a label" });
    l.append({ ...d, approver: "reviewer", reviewer: LABEL });
    const dec = recs(p).filter((x) => x.type === "decision");
    expect(dec.map((x) => x.reviewer)).toEqual([undefined, undefined, undefined, LABEL]);
    expect(verifyLedger(readFileSync(p, "utf8")).ok).toBe(true);
  });
  it("an edited reviewer label breaks the chain", () => {
    const p = tmp();
    openLedger({ path: p, keyFile: p + ".key" }).append({ ...d, approver: "reviewer", reviewer: LABEL });
    const edited = readFileSync(p, "utf8").replace(LABEL, "fedcba9876543210");
    const v = verifyLedger(edited);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.brokenSeq).toBe(1);
  });
});

describe("older ledgers are unaffected", () => {
  it("a version 2 ledger gets the label on append, keeps version 2, and verifies", () => {
    const p = tmp();
    openLedger({ path: p, keyFile: p + ".key", recordVersion: 2 }).append(d);
    openLedger({ path: p, keyFile: p + ".key" }).append({ ...d, approver: "reviewer", reviewer: LABEL });
    expect(recs(p).map((x) => x.v)).toEqual([2, 2, 2]);
    expect(verifyLedger(readFileSync(p, "utf8")).ok).toBe(true);
  });
  it("a version 1 (Ed25519) ledger with and without the label verifies", () => {
    const p = tmp();
    const l = openLedger({ path: p, keyFile: p + ".key", alg: "Ed25519" });
    l.append(d); l.append({ ...d, approver: "reviewer", reviewer: LABEL });
    expect(recs(p).map((x) => x.v)).toEqual([1, 1, 1]);
    expect(verifyLedger(readFileSync(p, "utf8")).ok).toBe(true);
  });
  it("a version 3 ledger written without the label verifies", () => {
    const p = tmp();
    openLedger({ path: p, keyFile: p + ".key" }).append({ ...d, approver: "reviewer" });
    expect("reviewer" in recs(p)[1]!).toBe(false);
    expect(verifyLedger(readFileSync(p, "utf8")).ok).toBe(true);
  });
});

describe("remoteApprovalHandler carries the label back", () => {
  const server = (resolved: Record<string, unknown>) => {
    let step = 0;
    return (async () => (++step === 1 ? Response.json({ status: "pending", id: "a1", statusUrl: "/api/approvals/run_1" }, { status: 202 }) : Response.json(resolved))) as unknown as typeof fetch;
  };
  const opts = { token: "t".repeat(32), pollMs: 1, onPending: () => undefined };
  it("withReviewer: { outcome, reviewer } from the status answer", async () => {
    const h = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, server({ status: "resolved", outcome: "allow_once", reviewer: LABEL }), { ...opts, withReviewer: true });
    expect(await h(prompt)).toEqual({ outcome: "allow_once", reviewer: LABEL });
  });
  it("withReviewer: a label in any other shape is dropped", async () => {
    const h = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, server({ status: "resolved", outcome: "allow_once", reviewer: "Alice" }), { ...opts, withReviewer: true });
    expect(await h(prompt)).toEqual({ outcome: "allow_once" });
  });
  it("withReviewer: a malformed answer is a rejection with no label", async () => {
    const h = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, server({ status: "resolved", outcome: "yes", reviewer: LABEL }), { ...opts, withReviewer: true });
    expect(await h(prompt)).toEqual({ outcome: "reject" });
  });
  it("without withReviewer the answer stays the bare outcome (unchanged for existing callers)", async () => {
    const h = remoteApprovalHandler("https://viewer.example/api/approvals", 5000, server({ status: "resolved", outcome: "allow_once", reviewer: LABEL }), opts);
    expect(await h(prompt)).toBe("allow_once");
  });
});
