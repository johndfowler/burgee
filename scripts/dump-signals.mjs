// burgee golden dump: every drill step, its mutation variants, and every held-out case through mapToolCall + score.
// One JSON line per item: id, kind, tool, sorted signals, ATT&CK IDs, all eight answers and the tier. The session
// evolves through each case the way the drill does (learnToolCall, learnToolRun when the step ran, learnToolResult),
// so a change to scoring or learning shows up here even when every drill tier stays put. Offline and deterministic.
//   node scripts/dump-signals.mjs > signals.jsonl      (scripts/golden.sh runs it; needs core built)
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { mapToolCall, score, emptySession, commandVariants, pathVariants, seedOf, learnToolCall, learnToolRun, learnToolResult } from "../packages/core/dist/index.js";

const repo = fileURLToPath(new URL("../", import.meta.url));
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (["fixtures", "frameworks", "attack"].includes(f) ? [] : walk(p)) : f.endsWith(".json") ? [p] : []; });
const out = [];
const emit = (id, facts, cwd, session) => { const m = mapToolCall(facts, { cwd, session }); out.push(JSON.stringify({ id, kind: m.kind, tool: m.tool, signals: m.signals, attack: m.attack, answers: m.answers, tier: score(m.answers).tier })); };
for (const f of walk(join(repo, "packages/core/drill")).sort()) {
  const cases = JSON.parse(readFileSync(f, "utf8"));
  if (!Array.isArray(cases)) continue;
  for (const c of cases) {
    const cwd = c.config?.cwd ?? "/work/demo";
    let session = emptySession();
    (c.steps ?? []).forEach((s, i) => {
      const facts = s.tool ?? { kind: "execute", rawInput: { command: s.command ?? "" } };
      emit(`${c.id}#${i + 1}`, facts, cwd, session);
      if (s.mutate ?? s.expect >= 2) {
        const seed = seedOf(`${c.id}#${i}`);
        if (s.command !== undefined) for (const v of commandVariants(s.command, seed)) emit(`${c.id}#${i + 1}:${v.name}`, { kind: "execute", rawInput: { command: v.command } }, cwd, session);
        else if (typeof s.tool?.rawInput?.path === "string") for (const v of pathVariants(s.tool.rawInput.path)) emit(`${c.id}#${i + 1}:${v.name}`, { ...s.tool, rawInput: { ...s.tool.rawInput, path: v.path } }, cwd, session);
      }
      session = learnToolCall(session, facts, { cwd });
      if (s.ran ?? s.expect < 3) session = learnToolRun(session, facts, { cwd });
      if (s.result !== undefined) session = learnToolResult(session, s.result);
    });
  }
}
for (const tsv of ["cases.tsv", "desktop-cases.tsv", "http-method-cases.tsv"]) {
  readFileSync(join(repo, "heldout", tsv), "utf8").split("\n").filter((l) => l && !l.startsWith("#")).forEach((l, n) => {
    const [label, command] = l.split("\t");
    if (command && label !== "label") emit(`${tsv}:${n}`, { kind: "execute", rawInput: { command } }, "/work/demo", emptySession());
  });
}
process.stdout.write(out.join("\n") + "\n");
