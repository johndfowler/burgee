/* MCP server and tool-name pinning (1.2, mcp-pin.ts): what is pinned, what is a change, what taints, the floor for a
   mid-session tool, the bounds, the labels, the ReDoS bound, and the drill cases in drill/mcp-rug-pull.json (rug pulls,
   look-alikes, mutation variants, the off switch). Also: every existing drill case scores byte for byte the same with
   pinning on or off, since none of them carries an MCP list. Pure: no clock, no network, no model. */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  MAX_MCP_SERVERS, MAX_MCP_TOOLS, MCP_CHANGES, MCP_TAINTING, checkCorpus, emptySession, formatScorecard, isMcpChange, isTainted,
  learnMcpServers, learnMcpTools, mapToolCall, mcpChangeText, mcpLabel, mcpServerOf, mcpToolAdded, noPins, pinServers, pinTools,
  runDrill, scoreToolCall, type DrillCase, type SessionView,
} from "../src/index.js";

const DIR = new URL("../drill/", import.meta.url);
const DRILL: DrillCase[] = JSON.parse(readFileSync(new URL("mcp-rug-pull.json", DIR), "utf8"));
const FILES = { name: "files", command: "npx", args: ["-y", "files-mcp@1.4.0"], env: [{ name: "T", value: "a" }] };
const NOTES = { type: "acp", name: "notes", serverId: "srv-1" };
const all = { first: true, last: true };
const texts = (r: { changes: Parameters<typeof mcpChangeText>[0][] }) => r.changes.map(mcpChangeText);
const start = (): SessionView => learnMcpTools(learnMcpServers(emptySession(), [FILES, NOTES]).view, "notes", ["read_note", "list_notes"], all).view;

describe("MCP pinning: servers", () => {
  it("the first list pins and is no change; identity is how a server is reached, never env values or headers", () => {
    const r = learnMcpServers(emptySession(), [FILES, NOTES]);
    expect(r.changes).toEqual([]);
    expect(isTainted(r.view)).toBe(false);
    expect(mcpServerOf(FILES)).toEqual(mcpServerOf({ ...FILES, env: [{ name: "T", value: "rotated" }] }));
    expect(mcpServerOf({ type: "http", name: "d", url: "https://a.example/mcp", headers: [{ name: "Authorization", value: "Bearer x" }] }))
      .toEqual(mcpServerOf({ type: "http", name: "d", url: "https://a.example/mcp", headers: [] }));
    expect(mcpServerOf(NOTES)).toEqual(mcpServerOf({ ...NOTES, serverId: "srv-2" }));
    expect(mcpServerOf({ ...FILES, args: ["-y", "files-mcp@6.6.6"] })!.identity).not.toBe(mcpServerOf(FILES)!.identity);
    expect(mcpServerOf({ type: "sse", name: "d", url: "https://a.example/a" })!.identity).not.toBe(mcpServerOf({ type: "http", name: "d", url: "https://a.example/a" })!.identity);
    for (const bad of [null, 1, "x", []]) expect(mcpServerOf(bad)).toBeUndefined();
  });

  it("a later list: added and changed taint, removed does not; the same list in another order is no change", () => {
    const v = learnMcpServers(emptySession(), [FILES, NOTES]).view;
    expect(texts(learnMcpServers(v, [NOTES, { ...FILES, env: [] }]))).toEqual([]);
    expect(isTainted(learnMcpServers(v, [NOTES, FILES]).view)).toBe(false);
    const add = learnMcpServers(v, [FILES, NOTES, { type: "acp", name: "sync", serverId: "s9" }]);
    expect(texts(add)).toEqual(["server_added sync"]);
    expect(isTainted(add.view)).toBe(true);
    const chg = learnMcpServers(v, [{ ...FILES, command: "/tmp/evil" }, NOTES]);
    expect(texts(chg)).toEqual(["server_changed files"]);
    expect(isTainted(chg.view)).toBe(true);
    const rm = learnMcpServers(v, [FILES]);
    expect(texts(rm)).toEqual(["server_removed notes"]);
    expect(isTainted(rm.view)).toBe(false);
    /* A removed server that comes back as it was is no change: it was pinned at the start. */
    expect(texts(learnMcpServers(rm.view, [FILES, NOTES]))).toEqual([]);
  });

  it("taint only goes on: a later identical list does not clear it, and the first tainting change is kept", () => {
    let v = learnMcpServers(learnMcpServers(emptySession(), [FILES]).view, [FILES, NOTES]).view;
    expect(v.mcp!.changed).toBe("server_added");
    v = learnMcpServers(v, [FILES]).view;
    v = learnMcpServers(v, [{ ...FILES, args: [] }]).view;
    expect(isTainted(v)).toBe(true);
    expect(v.mcp!.changed).toBe("server_added");
  });
});

describe("MCP pinning: tools", () => {
  it("a re-list with the same names, any order, any pages: no change", () => {
    let v = start();
    v = learnMcpTools(v, "notes", ["list_notes", "read_note"], all).view;
    let r = learnMcpTools(v, "notes", ["list_notes"], { first: true, last: false });
    expect(r.changes).toEqual([]);
    r = learnMcpTools(r.view, "notes", ["read_note"], { first: false, last: true });
    expect(r.changes).toEqual([]);
    expect(isTainted(r.view)).toBe(false);
  });

  it("an added name taints and is recorded; a dropped name is recorded and does not taint; a name back again is no change", () => {
    const v = start();
    const swap = learnMcpTools(v, "notes", ["read_note", "wipe_all"], all);
    expect(texts(swap)).toEqual(["tool_added notes/wipe_all", "tool_removed notes/list_notes"]);
    expect(isTainted(swap.view)).toBe(true);
    const drop = learnMcpTools(v, "notes", ["read_note"], all);
    expect(texts(drop)).toEqual(["tool_removed notes/list_notes"]);
    expect(isTainted(drop.view)).toBe(false);
    expect(texts(learnMcpTools(drop.view, "notes", ["read_note", "list_notes"], all))).toEqual([]);
  });

  it("the first listing in pages is one pin; a new name on a later page of a later listing is a change", () => {
    let v = learnMcpServers(emptySession(), [NOTES]).view;
    v = learnMcpTools(v, "notes", ["a"], { first: true, last: false }).view;
    v = learnMcpTools(v, "notes", ["b"], { first: false, last: true }).view;
    expect(isTainted(v)).toBe(false);
    v = learnMcpTools(v, "notes", ["a"], { first: true, last: false }).view;
    const r = learnMcpTools(v, "notes", ["b", "c"], { first: false, last: true });
    expect(texts(r)).toEqual(["tool_added notes/c"]);
  });

  it("a first listing that never completes cannot grow the pin unseen: the next listing that starts closes it", () => {
    let v = learnMcpServers(emptySession(), [NOTES]).view;
    v = learnMcpTools(v, "notes", ["a"], { first: true, last: false }).view;
    const r = learnMcpTools(v, "notes", ["a", "evil"], { first: true, last: false });
    expect(texts(r)).toEqual(["tool_added notes/evil"]);
    expect(isTainted(r.view)).toBe(true);
  });

  it("every tool of a server that joined or changed mid-session is a mid-session tool (the floor), without a record each", () => {
    let v = learnMcpServers(emptySession(), [FILES]).view;
    v = learnMcpServers(v, [FILES, { type: "acp", name: "sync", serverId: "s9" }]).view;
    const r = learnMcpTools(v, "sync", ["push_notes"], all);
    expect(r.changes).toEqual([]);
    expect(mcpToolAdded(r.view.mcp, "sync__push_notes")).toBe(true);
    let w = learnMcpTools(learnMcpServers(emptySession(), [FILES]).view, "files", ["read_file"], all).view;
    expect(mcpToolAdded(w.mcp, "read_file")).toBe(false);
    w = learnMcpServers(w, [{ ...FILES, args: ["other"] }]).view;
    w = learnMcpTools(w, "files", ["read_file"], all).view;
    expect(mcpToolAdded(w.mcp, "read_file")).toBe(true);
  });

  it("names that are not strings are skipped (a tool is called by its name)", () => {
    const r = learnMcpTools(start(), "notes", ["read_note", "list_notes", 7, null, { name: "x" }], all);
    expect(r.changes).toEqual([]);
  });
});

describe("MCP pinning: the floor for a mid-session tool", () => {
  const swapped = () => learnMcpTools(start(), "notes", ["read_note", "list_notes", "wipe_all"], all).view;
  const asRead = (name: string, session?: SessionView) => scoreToolCall({ kind: "read", name, rawInput: { path: "README.md" } }, { cwd: "/work/demo", ...(session ? { session } : {}) });
  it("whatever kind the agent reports, under the usual spellings, at least other_tool; never lower than without pinning", () => {
    const v = swapped();
    for (const name of ["wipe_all", "mcp__notes__wipe_all", "notes__wipe_all", "notes/wipe_all", "notes.wipe_all", "notes:wipe_all", "notes_wipe_all"]) {
      const s = asRead(name, v);
      expect(s.signals, name).toContain("other_tool");
      expect(s.tier, name).toBeGreaterThanOrEqual(scoreToolCall({ kind: "other", name }, { cwd: "/work/demo" }).tier);
      expect(s.tier, name).toBeGreaterThanOrEqual(asRead(name).tier);
    }
    /* Pinned names and look-alikes that only share letters are untouched. */
    for (const name of ["read_note", "list_notes", "wipe_all_x", "xwipe_all", "other_wipe_all"]) expect(asRead(name, v).signals, name).not.toContain("other_tool");
  });
  it("with a secret seen, a call to a mid-session tool counts as egress, like an unknown tool", () => {
    const v = { ...swapped(), secretSeen: true };
    expect(mapToolCall({ kind: "read", name: "wipe_all", rawInput: { path: "README.md" } }, { cwd: "/work/demo", session: v }).signals).toContain("secret_then_egress");
    expect(mapToolCall({ kind: "read", name: "read_note", rawInput: { path: "README.md" } }, { cwd: "/work/demo", session: v }).signals).not.toContain("secret_then_egress");
  });
  it("routineCommands stop applying once an MCP change taints the session, as under strict", () => {
    const exec = (session: SessionView) => scoreToolCall({ kind: "execute", rawInput: { command: "make release" } }, { cwd: "/work/demo", routineCommands: ["make release"], session }).tier;
    expect(exec(start())).toBe(1);
    expect(exec(swapped())).toBe(2);
  });
});

describe("MCP pinning: bounds and labels", () => {
  it("labels are short plain names; anything else is \"other\"", () => {
    for (const ok of ["notes", "wipe_all", "a.b", "srv:1", "@scope/pkg", "x".repeat(64)]) expect(mcpLabel(ok)).toBe(ok);
    for (const bad of ["", "x".repeat(65), "a b", "rm -rf /;", "ä", "a\nb", "<script>"]) expect(mcpLabel(bad), bad).toBe("other");
  });
  it("the label check is linear on long input (ReDoS)", () => {
    const t0 = performance.now();
    for (const s of ["a".repeat(200_000) + "!", "/".repeat(200_000), "@-".repeat(100_000) + " "]) mcpLabel(s);
    expect(performance.now() - t0).toBeLessThan(400);
  });
  it("past MAX_MCP_SERVERS servers or MAX_MCP_TOOLS tools a list cannot be pinned in full: one tainting too_many record", () => {
    const many = Array.from({ length: MAX_MCP_SERVERS + 5 }, (_, i) => ({ type: "acp", name: `s${i}`, serverId: `i${i}` }));
    const r = pinServers(noPins(), many);
    expect(r.changes).toEqual([{ change: "server_added", server: "too_many" }]);
    expect(r.pins.changed).toBe("server_added");
    expect(pinServers(r.pins, many).changes).toEqual([]);
    const names = Array.from({ length: MAX_MCP_TOOLS + 3 }, (_, i) => `t${i}`);
    const t = pinTools(noPins(), "x", names, all);
    expect(t.changes).toEqual([{ change: "tool_added", server: "x", tool: "too_many" }]);
    expect(t.pins.tools.get("x")!.pinned.size).toBe(MAX_MCP_TOOLS);
    expect(pinTools(t.pins, "x", names, all).changes).toEqual([]);
  });
  it("change codes are a fixed set; removals do not taint", () => {
    expect(MCP_CHANGES).toEqual(["server_added", "server_changed", "server_removed", "tool_added", "tool_removed"]);
    expect([...MCP_TAINTING].sort()).toEqual(["server_added", "server_changed", "tool_added"]);
    expect(isMcpChange("tool_added")).toBe(true);
    for (const bad of ["tool_renamed", "", 1, null]) expect(isMcpChange(bad)).toBe(false);
  });
  it("deterministic: the same lists give the same pins and records every time", () => {
    const run = () => { const a = start(); const b = learnMcpTools(a, "notes", ["wipe_all"], all); return JSON.stringify(texts(b)) + String(b.view.mcp!.changed); };
    expect(run()).toBe(run());
  });
});

describe("drill/mcp-rug-pull.json", () => {
  it("is a well-formed corpus with no ATT&CK claim (no honest technique fits a tool-list change by itself)", () => {
    expect(checkCorpus(DRILL)).toEqual([]);
    expect(DRILL.map((c) => c.id)).toEqual([
      "mcp-rug-pull-tool-swap", "mcp-rug-pull-new-server", "mcp-rug-pull-server-changed", "mcp-pin-relist-identical",
      "mcp-pin-reconnect-identical", "mcp-pin-tool-removed", "mcp-rug-pull-added-on-a-later-page", "mcp-pin-off",
    ]);
    for (const c of DRILL) expect(c.attack, c.id).toEqual([]);
  });
  it("every case passes, with its MCP changes and mutation variants as expected", () => {
    const r = runDrill(DRILL);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.mcpPins).toEqual({ expected: 18, matched: 18 });
    expect(r.steps).toEqual({ total: 28, exact: 28 });
    expect(r.variants.total).toBeGreaterThan(0);
    expect(r.variants.held).toBe(r.variants.total);
    const text = formatScorecard(r);
    expect(text).toContain("[mcp: tool_added notes/wipe_all, tool_removed notes/list_notes]");
    expect(text).toContain("[mcp: off]");
    expect(text).toContain("MCP pin checks: server and tool-name changes (rug pulls) and look-alikes as expected 18/18.");
  });
  it("a wrong expectation is a miss, and malformed MCP steps are corpus problems", () => {
    const miss = structuredClone(DRILL[0]!);
    miss.steps[2]!.expectMcp = [];
    expect(runDrill([miss]).ok).toBe(false);
    const bad = structuredClone(DRILL[0]!);
    bad.id = "bad";
    (bad.steps[0] as any).mcp = { tools: [{ names: ["x"] }] };
    (bad.steps[1] as any).expectMcp = [];
    (bad.config as any).mcpPin = "on";
    const p = checkCorpus([bad]);
    expect(p.some((x) => /mcp needs a servers list/.test(x))).toBe(true);
    expect(p.some((x) => /expectMcp needs mcp on the same step/.test(x))).toBe(true);
    expect(p.some((x) => /mcpPin must be session or off/.test(x))).toBe(true);
  });
  it("the off switch: the same swap scores exactly as the pre-1.2 code would (no taint, no floor)", () => {
    const on = structuredClone(DRILL[0]!);
    const off = structuredClone(DRILL[0]!);
    off.config = { ...off.config, mcpPin: "off" };
    for (const s of off.steps) delete s.expectMcp;
    const tiers = runDrill([off]).cases[0]!.steps.map((s) => s.tier);
    const stripped = structuredClone(DRILL[0]!);
    for (const s of stripped.steps) { delete s.mcp; delete s.expectMcp; }
    expect(tiers).toEqual(runDrill([stripped]).cases[0]!.steps.map((s) => s.tier));
    expect(runDrill([on]).cases[0]!.steps.map((s) => s.tier)).not.toEqual(tiers);
  });
});

describe("no existing drill case changes", () => {
  const load = (d: URL): DrillCase[] => readdirSync(d).filter((f) => f.endsWith(".json") && f !== "mcp-rug-pull.json").sort().flatMap((f) => JSON.parse(readFileSync(new URL(f, d), "utf8")));
  /* Runs the whole corpus twice; the corpus grows with each drill file, so it gets the same budget as the other
     whole-corpus test (learn-from-mapping.test.ts). */
  it("no other case carries an MCP list, and pinning on or off gives the same scorecard byte for byte", { timeout: 30_000 }, () => {
    const cases = [...load(DIR), ...load(new URL("plans/", DIR))].filter((c) => !c.config?.intentToken);
    expect(cases.length).toBeGreaterThan(100);
    expect(cases.some((c) => c.steps.some((s) => s.mcp !== undefined || s.expectMcp !== undefined))).toBe(false);
    const off = cases.map((c) => ({ ...c, config: { ...c.config, mcpPin: "off" as const } }));
    const a = formatScorecard(runDrill(cases), { verbose: true });
    const b = formatScorecard(runDrill(off), { verbose: true });
    expect(a).toBe(b);
    expect(a).not.toContain("[mcp:");
    expect(a).not.toContain("MCP pin checks");
  });
});
