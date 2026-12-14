// The public API surface of the two published packages, read from their source entry points (no build needed):
// every exported name, marked "type" or "value". Used by packages/proxy/test/api-freeze.test.ts against the committed
// snapshots in api/. Run `node scripts/api-surface.mjs --write` after an intended API change and say why in the PR.
// Pure text reading: export lists, `export * from` (followed inside the package), and `export <kind> Name` declarations.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CORE_SRC = join(ROOT, "packages/core/src/index.ts");

function strip(src) { return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1"); }

export function surfaceOf(file, seen = new Set()) {
  const out = new Map();
  if (seen.has(file)) return out;
  seen.add(file);
  const src = strip(readFileSync(file, "utf8"));
  const put = (name, kind) => { if (!out.has(name) || out.get(name) === "type") out.set(name, kind); };
  for (const m of src.matchAll(/export\s+\*\s+from\s+"([^"]+)"/g)) {
    const spec = m[1];
    const target = spec === "@johndfowler/burgee-core" ? CORE_SRC : join(dirname(file), spec.replace(/\.js$/, ".ts"));
    for (const [n, k] of surfaceOf(target, seen)) put(n, k);
  }
  for (const m of src.matchAll(/export\s+(type\s+)?\{([^}]*)\}/g)) {
    const allTypes = Boolean(m[1]);
    for (const raw of m[2].split(",")) {
      const part = raw.trim();
      if (!part) continue;
      const isType = allTypes || part.startsWith("type ");
      const name = part.replace(/^type\s+/, "").split(/\s+as\s+/).pop().trim();
      put(name, isType ? "type" : "value");
    }
  }
  for (const m of src.matchAll(/export\s+(declare\s+)?(async\s+)?(function\*?|const|let|class|enum|type|interface)\s+([A-Za-z_$][\w$]*)/g)) {
    put(m[4], m[3] === "type" || m[3] === "interface" ? "type" : "value");
  }
  return out;
}

export function snapshot(pkg) {
  const entry = { core: CORE_SRC, proxy: join(ROOT, "packages/proxy/src/index.ts"), "proxy-dial": join(ROOT, "packages/proxy/src/dial.ts") }[pkg];
  const s = surfaceOf(entry);
  return [...s].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([n, k]) => `${k} ${n}`).join("\n") + "\n";
}
export const PACKAGES = ["core", "proxy", "proxy-dial"];

if (process.argv.includes("--write")) {
  for (const p of PACKAGES) writeFileSync(join(ROOT, "api", `${p}.api.txt`), snapshot(p));
  process.stdout.write("api: snapshots written\n");
}
