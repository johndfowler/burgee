import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const viewerRoot = resolve(here, "..");
const outDir = resolve(viewerRoot, "assets");
mkdirSync(outDir, { recursive: true });

const indexDistPath = fileURLToPath(import.meta.resolve("@johndfowler/burgee"));
const proxyRoot = dirname(dirname(indexDistPath));
const srcCli = resolve(proxyRoot, "src/cli.ts");
const distCli = resolve(dirname(indexDistPath), "cli.js");
const entryPoint = existsSync(srcCli) ? srcCli : distCli;

await build({
  entryPoints: [entryPoint],
  outfile: resolve(outDir, "burgee-cli.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: ["node22"],
  banner: {
    js: 'import { createRequire as __burgeeCreateRequire } from "node:module"; const require = __burgeeCreateRequire(import.meta.url);',
  },
});
