// Keeps the "deterministic · no AI" promise honest as burgee grows.
// The core scorer must stay pure: no runtime dependencies, no imports
// beyond its own files, no network, no model, no clock, no randomness.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const srcDir = join(root, "src");
const sources = readdirSync(srcDir, { recursive: true })
  .map(String)
  .filter((f) => /\.(ts|mts|js|mjs)$/.test(f))
  .map((f) => ({ file: f, text: readFileSync(join(srcDir, f), "utf8") }));

// Blank out comments, strings, template text, and regex literals, so the
// checks below read only code. core's own detection rules are regex
// literals that name things like fetch( and WebSocket on purpose.
function codeOnly(src: string): string {
  let out = "";
  let i = 0;
  let prev = ""; // last significant code character
  const regexCanStart = (c: string) => c === "" || "(,=:[!&|?{};+-*%<>~^".includes(c);
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "/" && n === "*") { const e = src.indexOf("*/", i + 2); i = e < 0 ? src.length : e + 2; out += " "; continue; }
    if (c === "'" || c === '"' || c === "`") {
      i++;
      while (i < src.length && src[i] !== c) { if (src[i] === "\\") i++; i++; }
      i++; out += '""'; prev = '"'; continue;
    }
    if (c === "/" && regexCanStart(prev)) {
      let inClass = false;
      i++;
      while (i < src.length) {
        const r = src[i];
        if (r === "\\") { i += 2; continue; }
        if (r === "[") inClass = true; else if (r === "]") inClass = false;
        else if (r === "/" && !inClass) break;
        else if (r === "\n") break;
        i++;
      }
      i++;
      while (i < src.length && /[a-z]/i.test(src[i])) i++;
      out += "/r/"; prev = "/"; continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = /[\w$)\]]/.test(c) ? "w" : c;
    i++;
  }
  return out;
}

const specifiers = (text: string) =>
  [
    ...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/gm),
    ...text.matchAll(/^\s*import\s*["']([^"']+)["']/gm),
    ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
    ...text.matchAll(/\brequire\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((m) => m[1]);

const banned: [string, RegExp][] = [
  ["network call (fetch)", /\bfetch\s*\(/],
  ["network call (XMLHttpRequest)", /\bXMLHttpRequest\b/],
  ["network call (WebSocket)", /\bWebSocket\b/],
  ["environment read", /\bprocess\.env\b/],
  ["randomness", /\bMath\.random\s*\(/],
  ["randomness", /\bcrypto\.(randomUUID|getRandomValues)\b/],
  ["clock", /\bDate\.now\s*\(/],
  ["clock", /\bnew Date\s*\(\s*\)/],
  ["clock", /\bperformance\.now\s*\(/],
  ["dynamic code", /\beval\s*\(|\bnew Function\s*\(/],
];

describe("core stays pure (deterministic, no AI)", () => {
  it("has zero runtime dependencies", () => {
    for (const field of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies", "bundledDependencies"]) {
      const value = pkg[field] ?? {};
      expect(Object.keys(value), `packages/core/package.json "${field}" must stay empty`).toEqual([]);
    }
  });

  it("finds source files to check", () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it("imports only its own files", () => {
    const outside = sources.flatMap(({ file, text }) =>
      specifiers(text).filter((s) => !s.startsWith("./") && !s.startsWith("../")).map((s) => `${file}: ${s}`),
    );
    expect(outside, "core may import only its own files: no packages, no node: modules, no model SDKs").toEqual([]);
  });

  it("makes no network, model, clock, randomness, or environment calls", () => {
    const hits = sources.flatMap(({ file, text }) =>
      banned.filter(([, re]) => re.test(codeOnly(text))).map(([what]) => `${file}: ${what}`),
    );
    expect(hits).toEqual([]);
  });
});
