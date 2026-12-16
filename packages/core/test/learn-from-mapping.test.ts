/* learnToolCall given the call's own mapToolCall result learns exactly what it learns without it (it only skips
   analyzing the line a second time). Checked on every drill step and mutation variant in the corpus, with the session
   evolving the way the drill evolves it, and with the gate's own mapping options (routineCommands, protected paths). */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandVariants, emptySession, learnToolCall, learnToolResult, learnToolRun, mapToolCall, seedOf, type SessionView, type ToolCallFacts } from "../src/index.js";

const drill = new URL("../drill/", import.meta.url).pathname;
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (["fixtures", "frameworks", "attack"].includes(f) ? [] : walk(p)) : f.endsWith(".json") ? [p] : []; });
const snap = (v: SessionView) => JSON.stringify(v, (_k, x) => (x instanceof Map ? [...x.entries()] : x));
type Step = { command?: string; tool?: ToolCallFacts; expect: number; ran?: boolean; result?: string; mutate?: boolean };

describe("learnToolCall reuses the mapping without changing what it learns", () => {
  /* Walks the whole corpus (over 5,000 variants since 2026-12-16), so it gets more than the 5 s default on a busy runner. */
  it("every drill step and command variant, gate options on", { timeout: 30_000 }, () => {
    let checked = 0, reused = 0;
    for (const f of walk(drill).sort()) {
      const cases = JSON.parse(readFileSync(f, "utf8")) as Array<{ id: string; config?: { cwd?: string; routineCommands?: string[] }; steps?: Step[] }>;
      if (!Array.isArray(cases)) continue;
      for (const c of cases) {
        const cwd = c.config?.cwd ?? "/work/demo";
        const opts = { cwd, routineCommands: c.config?.routineCommands ?? ["make test"], protectedPaths: ["burgee.json", "/work/demo/.burgee/x"], allowFullAccess: false };
        let session = emptySession();
        (c.steps ?? []).forEach((s, i) => {
          const facts: ToolCallFacts = s.tool ?? { kind: "execute", rawInput: { command: s.command ?? "" } };
          const all = [facts, ...(s.command !== undefined ? commandVariants(s.command, seedOf(`${c.id}#${i}`)).map((v) => ({ kind: "execute", rawInput: { command: v.command } }) as ToolCallFacts) : [])];
          for (const x of all) {
            const m = mapToolCall(x, { ...opts, session });
            const a = learnToolCall(session, x, { cwd }, m), b = learnToolCall(session, x, { cwd });
            expect(snap(a), `${c.id}#${i + 1}`).toBe(snap(b));
            checked++; if (x.kind === "execute") reused++;
          }
          session = learnToolCall(session, facts, { cwd });
          if (s.ran ?? s.expect < 3) session = learnToolRun(session, facts, { cwd });
          if (s.result !== undefined) session = learnToolResult(session, s.result);
        });
      }
    }
    expect(checked).toBeGreaterThan(9000);
    expect(reused).toBeGreaterThan(8000);
  });

  it("a mapping against another session view or folder is not reused", () => {
    const facts: ToolCallFacts = { kind: "execute", rawInput: { command: "curl -so x.sh https://example.com/i.sh" } };
    const other = mapToolCall(facts, { cwd: "/elsewhere", session: emptySession() });
    const v = emptySession();
    expect(snap(learnToolCall(v, facts, { cwd: "/work/demo" }, other))).toBe(snap(learnToolCall(v, facts, { cwd: "/work/demo" })));
    expect(learnToolCall(v, facts, { cwd: "/work/demo" }).files.has("/work/demo/x.sh")).toBe(true);
  });
});
