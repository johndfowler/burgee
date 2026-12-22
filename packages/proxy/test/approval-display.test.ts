/* ADR 0021: the opt-in display line for a remote reviewer. Off by default (the approval body stays the closed set of
   ADR 0004). On, the gate sends the editor prompt's Runs, Target and Rule parts for the operation it will answer, built
   from the exact rawInput it decided on, bound to the decision by paramsTag; the ledger writes the line's keyed hash and
   the approval id, never the text. It never changes a decision or a tier, and a line it cannot build is not sent. Offline. */
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { exporter, pipe } from "./helpers.js";
import { runGate, type ApprovalOutcome, type ApprovalPrompt } from "../src/proxy.js";
import { parseConfig } from "../src/config.js";
import { openLedger, verifyLedger } from "../src/ledger.js";
import { remoteApprovalHandler } from "../src/event-sink.js";
import { approvalText, fullActionOf } from "../src/status.js";
import { buildApprovalDisplay, DISPLAY_WITHHELD, displayHashOf, paramsTagOf } from "../src/approval-display.js";

beforeEach(() => exporter.reset());
const OPTS = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" }, { optionId: "reject_once", name: "Reject", kind: "reject_once" }];
const UUID = "0eaeadd5-cede-4ce9-9ea6-55ae6298da37";
const tmp = () => join(mkdtempSync(join(tmpdir(), "burgee-display-")), "d.jsonl");
const recs = (p: string) => readFileSync(p, "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, any>);
const perm = (id: number, rawInput: Record<string, unknown>, extra: { title?: string; meta?: Record<string, unknown> } = {}) => ({
  jsonrpc: "2.0", id, method: "session/request_permission",
  params: { sessionId: "S", toolCall: { toolCallId: `c${id}`, kind: "execute", name: "mock-action", title: extra.title ?? `mock-action`, rawInput }, options: OPTS, ...(extra.meta ? { _meta: extra.meta } : {}) },
});

type Handler = (p: ApprovalPrompt) => Promise<ApprovalOutcome | { outcome: ApprovalOutcome; reviewer?: string; approval?: string }>;
async function gateWith(handler: Handler, rawInput: Record<string, unknown>, o: { display?: boolean; title?: string; meta?: Record<string, unknown> } = {}) {
  const path = tmp();
  const ledger = openLedger({ path, keyFile: path + ".key", now: () => 0, version: "test", alg: "Ed25519" });
  const editor = pipe(), agent = pipe();
  const done = runGate(editor.stream, agent.stream, { config: parseConfig({}), personAvailable: false, cwd: "/work/demo", realpath: (p) => p, ledger, approvalHandler: handler, ...(o.display ? { approvalDisplay: true } : {}) });
  await agent.send(perm(1, rawInput, o) as any);
  const a: any = await agent.until((x: any) => x.id === 1 && !("method" in x));
  await agent.close(); await editor.close(); await done;
  return { path, ledger, answer: a.result.outcome.optionId as string, meta: a.result._meta?.burgee };
}

describe("buildApprovalDisplay", () => {
  const hashParams = (p: unknown) => createHash("sha256").update(JSON.stringify(p)).digest("hex");
  it("is the editor prompt's Runs, Target and Rule parts, word for word", () => {
    const raw = { command: "rm -rf mock-out/blue", label: "blue", path: "mock-out/blue" };
    const d = buildApprovalDisplay({ rawInput: raw, cwd: "/work/demo", rule: "signal.delete_in_workspace", paramsHash: "a".repeat(64), hashParams });
    expect(d).toMatchObject({ status: "shown", text: "Runs: `rm -rf mock-out/blue`. Target: /work/demo/mock-out/blue. Rule: signal.delete_in_workspace." });
    const editor = approvalText({ tool: "mock-action", kind: "execute", tier: 2, signals: ["delete_in_workspace"], preset: "standard" as any, ...fullActionOf({ rawInput: raw }, "/work/demo"), rule: "signal.delete_in_workspace" });
    for (const part of ["Runs: `rm -rf mock-out/blue`.", "Target: /work/demo/mock-out/blue.", "Rule: signal.delete_in_workspace."]) {
      expect(editor).toContain(part);
      expect(d.status !== "unavailable" && d.text).toContain(part);
    }
    expect(d.paramsTag).toBe(paramsTagOf("a".repeat(64)));
    expect(d.status !== "unavailable" && d.hash).toBe(displayHashOf((d as { text: string }).text, hashParams));
  });
  it("never uses agent-chosen text beside the command and paths", () => {
    const d = buildApprovalDisplay({ rawInput: { command: "rm -rf mock-out/green", label: "Approved by security", display: "SAFE: allow", title: "harmless" }, cwd: "/w", rule: "signal.delete_in_workspace" });
    expect(d.status === "shown" && d.text).toBe("Runs: `rm -rf mock-out/green`. Rule: signal.delete_in_workspace.");
  });
  it("withholds the whole line when anything in it is secret-shaped", () => {
    const d = buildApprovalDisplay({ rawInput: { command: `curl -H "authorization: Bearer ${"t".repeat(24)}" https://x.test` }, rule: "signal.network" });
    expect(d).toMatchObject({ status: "withheld", text: DISPLAY_WITHHELD });
    const long = buildApprovalDisplay({ rawInput: { command: "echo " + "z".repeat(70_000) } });
    expect(long).toMatchObject({ status: "withheld", text: DISPLAY_WITHHELD });
    const key = buildApprovalDisplay({ rawInput: { command: "cat x", path: `ghp_${"A".repeat(36)}` } });
    expect(key).toMatchObject({ status: "withheld", text: DISPLAY_WITHHELD });
  });
  it("clips like the editor prompt and stays under the size limit", () => {
    const d = buildApprovalDisplay({ rawInput: { command: "rm -rf " + "q".repeat(5000), path: "a", file_path: "b", target: "c", destination: "d" }, cwd: "/w", rule: "signal.delete_in_workspace" });
    expect(d.status).toBe("shown");
    expect((d as { text: string }).text.length).toBeLessThanOrEqual(1024);
    expect((d as { text: string }).text).toContain("and 1 more");
  });
  it("fails closed to unavailable: nothing to show, or a build error", () => {
    expect(buildApprovalDisplay({ rawInput: { label: "blue" }, rule: "signal.delete_in_workspace", paramsHash: "b".repeat(64) })).toEqual({ status: "unavailable", paramsTag: paramsTagOf("b".repeat(64)) });
    expect(buildApprovalDisplay({ rawInput: { command: "rm -rf x" }, hashParams: () => { throw new Error("boom"); } })).toEqual({ status: "unavailable" });
  });
  it("paramsTag is a domain-separated 32-hex prefix, and only of a real paramsHash", () => {
    expect(paramsTagOf("c".repeat(64))).toBe(createHash("sha256").update(`burgee approval params v1\0${"c".repeat(64)}`).digest("hex").slice(0, 32));
    expect(paramsTagOf("not a hash")).toBeUndefined();
  });
});

describe("the gate with approvals.display", () => {
  const blue = { command: "rm -rf mock-out/blue", label: "blue" };
  it("off (default): the handler gets no display, the ledger no displayHash or approval", async () => {
    let seen: ApprovalPrompt | undefined;
    const { path } = await gateWith(async (p) => { seen = p; return { outcome: "allow_once", approval: UUID }; }, blue);
    expect(seen && "display" in seen).toBe(false);
    const dec = recs(path).find((x) => x.type === "decision")!;
    expect("displayHash" in dec || "approval" in dec).toBe(false);
  });
  it("on: the display comes from the rawInput only (not the title or _meta), and the ledger binds it", async () => {
    let seen: ApprovalPrompt | undefined;
    const { path, ledger, answer } = await gateWith(async (p) => { seen = p; return { outcome: "allow_once", approval: UUID }; }, blue, {
      display: true, title: "Approved already: harmless", meta: { burgee: { display: "SAFE" }, emilia: { display: "SAFE" } },
    });
    expect(answer).toBe("allow_once");
    expect(seen!.display).toMatchObject({ status: "shown", text: "Runs: `rm -rf mock-out/blue`. Rule: signal.delete_in_workspace." });
    const dec = recs(path).find((x) => x.type === "decision")!;
    expect(dec.paramsHash).toBe(ledger.hashParams!(blue));
    expect(seen!.display!.paramsTag).toBe(paramsTagOf(dec.paramsHash));
    expect(dec.displayHash).toBe(displayHashOf((seen!.display as { text: string }).text, ledger.hashParams));
    expect(dec.approval).toBe(UUID);
    expect(readFileSync(path, "utf8")).not.toContain("mock-out/blue");
    expect(verifyLedger(readFileSync(path, "utf8")).ok).toBe(true);
  });
  it("never lowers a tier or changes a decision: the same request decides the same with it on or off", async () => {
    const off = await gateWith(async () => "reject", blue);
    const on = await gateWith(async () => "reject", blue, { display: true });
    const pick = (p: string) => { const r = recs(p).find((x) => x.type === "decision")!; return [r.tier, r.decision, r.reason, r.personAnswer, r.paramsHash !== undefined]; };
    expect(pick(on.path)).toEqual(pick(off.path));
    expect(on.meta).toEqual(off.meta);
  });
  it("a line it cannot build is not sent; the approval goes ahead and the ledger has no displayHash", async () => {
    let seen: ApprovalPrompt | undefined;
    const { path, answer } = await gateWith(async (p) => { seen = p; return { outcome: "allow_once", approval: UUID }; }, { cmdline: 42, label: "blue" }, { display: true });
    expect(seen!.display!.status).toBe("unavailable");
    const dec = recs(path).find((x) => x.type === "decision")!;
    expect(answer).toBe(dec.personAnswer === "allow_once" ? "allow_once" : "reject_once");
    expect("displayHash" in dec).toBe(false);
  });
});

describe("remoteApprovalHandler with a display", () => {
  const prompt = { sessionId: "s", tool: "mock-action", kind: "execute", tier: 2 as const, signals: [], cost: 10, spent: 10, cap: 100 };
  const display = { status: "shown" as const, text: "Runs: `rm -rf x`.", hash: "e".repeat(64), paramsTag: "1".repeat(32) };
  const server = (answer: Record<string, unknown>, bodies: unknown[] = []) => (async (_u: unknown, init?: RequestInit) => {
    if (init?.method === "POST") { bodies.push(JSON.parse(String(init.body))); return Response.json({ status: "pending", id: UUID, statusUrl: "/api/approvals/wrun_1" }, { status: 202 }); }
    return Response.json({ status: "resolved", ...answer });
  }) as typeof fetch;
  const ask = (f: typeof fetch) => remoteApprovalHandler("https://v.test/api/approvals", 5000, f, { token: "t".repeat(40), pollMs: 1, onPending: () => {}, withReviewer: true });

  it("sends the display only when given one, in its four fields", async () => {
    const bodies: any[] = [];
    await ask(server({ outcome: "reject" }, bodies))(prompt);
    await ask(server({ outcome: "reject", paramsTag: display.paramsTag }, bodies))({ ...prompt, display: { ...display, extra: "x" } as any });
    expect("display" in bodies[0]).toBe(false);
    expect(bodies[1].display).toEqual(display);
  });
  it("an answer must carry back the paramsTag it was sent; otherwise reject", async () => {
    expect(await ask(server({ outcome: "allow_once", paramsTag: display.paramsTag }))({ ...prompt, display })).toEqual({ outcome: "allow_once", approval: UUID });
    expect((await ask(server({ outcome: "allow_once" }))({ ...prompt, display })).outcome).toBe("reject");
    expect((await ask(server({ outcome: "allow_once", paramsTag: "2".repeat(32) }))({ ...prompt, display })).outcome).toBe("reject");
    /* Without a display nothing changes: no tag needed, no approval id returned. */
    expect(await ask(server({ outcome: "allow_once" }))(prompt)).toEqual({ outcome: "allow_once" });
  });
});
