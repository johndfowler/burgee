// About 70-second demo. Replays a recorded fx 0.0.19 session through the real burgee gate. No model, no network.
//   npm run build && npm run demo            (prints to the terminal, paced for reading)
//   node scripts/demo.mjs --cast demo/burgee-demo.cast --fast   (writes an asciinema v2 recording)
import { readFileSync, writeFileSync } from "node:fs";
import { runGate, parseConfig, createStatusLine } from "../packages/proxy/dist/index.js";

const castPath = process.argv.includes("--cast") ? process.argv[process.argv.indexOf("--cast") + 1] : undefined;
const fast = process.argv.includes("--fast");
const frames = []; const t0 = Date.now(); let clock = 0;
const out = (s = "") => { process.stdout.write(s + "\n"); frames.push([+(clock).toFixed(3), "o", s.replace(/\n/g, "\r\n") + "\r\n"]); };
const pause = async (s) => { clock += s; if (!fast) await new Promise((r) => setTimeout(r, s * 1000)); };
const B = "\x1b[1m", D = "\x1b[2m", G = "\x1b[32m", Y = "\x1b[33m", R = "\x1b[31m", X = "\x1b[0m";

const fixture = readFileSync(new URL("../packages/proxy/test/fixtures/fx-0.0.19-ask.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  .filter((l) => l.dir === "agent->client" && l.msg.method === "session/request_permission").map((l) => l.msg);
const say = (tc) => tc.rawInput?.command ? `run  ${tc.rawInput.command}` : tc.rawInput?.path ? `write  ${tc.rawInput.path}` : tc.title;

function pipe() {
  const a = new TransformStream(), b = new TransformStream();
  const w = a.writable.getWriter(); const got = [];
  (async () => { for await (const m of b.readable) got.push(m); })();
  return { stream: { readable: a.readable, writable: b.writable }, send: (m) => w.write(m), close: () => w.close(), got };
}
const wait = async (f) => { for (let i = 0; i < 200; i++) { const x = f(); if (x) return x; await new Promise((r) => setTimeout(r, 5)); } };

async function session(title, config, only = () => true) {
  out(`${B}${title}${X}`); await pause(1.2);
  const editor = pipe(), agent = pipe(); const events = [];
  const cfg = parseConfig(config);
  /* The same status line burgee keeps on stderr, collected here and printed after each step. */
  let status = ""; const line = createStatusLine({ write: (s) => { status = s.trimEnd(); }, tty: false, color: false, preset: cfg.preset });
  /* No symbolic links in a replay: scopes are checked on the normalized path only, so the recording never depends on this disk. */
  const done = runGate(editor.stream, agent.stream, { config: cfg, cwd: "/work/demo", realpath: (p) => p,
    onDecision: (e) => { events.push(e); line.decision(e.decision); }, onAnswer: (a) => line.answer(a.answer) });
  for (const m of fixture.filter(only)) {
    out(`  fx wants to ${Y}${say(m.params.toolCall)}${X}`); await pause(1.4);
    await agent.send(m);
    const forwarded = await wait(() => editor.got.find((x) => x.id === m.id) || agent.got.find((x) => x.id === m.id));
    const e = events.at(-1);
    const asked = editor.got.find((x) => x.id === m.id);
    if (asked) {
      out(`  ${Y}tier 2: asks you${X}  ${D}(you answer "allow once")${X}`);
      out(`  ${D}${asked.params.toolCall.title.replace(/ \("[^"]*"\)/, "")}${X}`);
      await editor.send({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
      await wait(() => agent.got.find((x) => x.id === m.id));
    } else if (e.decision === "allow") out(`  ${G}tier 1: allowed${X}${e.scoped ? `  ${D}(inside a declared scope)${X}` : ""}`);
    else out(`  ${R}${e.reason === "budget_exhausted" ? "budget spent: refused" : "tier 3: refused, never runs"}${X}`);
    out(`  ${status}  ${D}budget ${events.at(-1).spent}/${events.at(-1).cap}${X}`); await pause(1.6);
  }
  await agent.close(); await editor.close(); await done; out(); await pause(1);
}

out(`${B}burgee${X}: a blast-radius gate for fx`); await pause(1);
out(`${D}Before your coding agent does something, burgee checks how much damage it could do,`);
out(`and stops it past a limit you set. Replaying a recorded fx 0.0.19 session. No model is called.${X}`); out(); await pause(3.5);
out(`${D}$ burgee -- fx acp --ask${X}`); await pause(1);
await session("Session 1: default budget (100 points; tier 1 costs 1, tier 2 costs 10)", {});
out(`${D}$ echo '{"budget":{"cap":12}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 2: a tight budget of 12 points", { budget: { cap: 12 } });
const scratch = (m) => /rm -rf build|curl/.test(m.params.toolCall.rawInput?.command ?? "");
out(`${B}The dial: presets and scopes.${X} ${D}burgee is strict by design. Tune it with a preset and declared scopes, never by making it guess.${X}`); await pause(2.5);
out(`${D}$ echo '{"preset":"standard","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 3: standard preset, build/ declared as scratch", { preset: "standard", scopes: { paths: ["./build/**"] } }, scratch);
out(`${D}$ echo '{"preset":"strict","scopes":{"paths":["./build/**"]}}' > burgee.json && burgee -- fx acp --ask${X}`); await pause(1.5);
await session("Session 4: strict preset, same scopes (strict ignores them)", { preset: "strict", scopes: { paths: ["./build/**"] } }, scratch);
out(`${D}Scopes only ever move tier 2 to tier 1. Tier 3 (curl | sh above) never moves, under any preset.${X}`); out(); await pause(2.5);
out(`${B}What it recorded:${X} one OpenTelemetry span per decision with fixed codes only`);
out(`${D}(gen_ai.tool.name, burgee.tier, burgee.decision, error.type ...). Never the command or the file path.${X}`); await pause(3);
out(`github.com/johndfowler/burgee`);
if (castPath) {
  writeFileSync(castPath, [JSON.stringify({ version: 2, width: 100, height: 30, timestamp: Number(process.env.SOURCE_DATE_EPOCH ?? 1796774400) /* fixed, so the recording is the same on every run */, title: "burgee: a blast-radius gate for fx (recorded replay, no model)", env: { TERM: "xterm-256color", SHELL: "/bin/bash" } }), ...frames.map((f) => JSON.stringify(f))].join("\n") + "\n");
  console.error(`wrote ${castPath} (${clock.toFixed(1)} s)`);
}
