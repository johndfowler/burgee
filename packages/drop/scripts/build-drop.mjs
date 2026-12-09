import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, "..");
const repoRoot = resolve(pkgRoot, "../..");
const distDir = resolve(pkgRoot, "dist");
const siteDir = resolve(distDir, "site");

rmSync(distDir, { recursive: true, force: true });
mkdirSync(siteDir, { recursive: true });

await build({
  entryPoints: [resolve(repoRoot, "packages/core/src/index.ts")],
  outfile: resolve(siteDir, "burgee-core.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
});

copyFileSync(resolve(pkgRoot, "src/index.html"), resolve(siteDir, "index.html"));
copyFileSync(resolve(pkgRoot, "src/styles.css"), resolve(siteDir, "styles.css"));
copyFileSync(
  resolve(repoRoot, "packages/proxy/test/fixtures/fx-0.0.19-via-burgee.spans.jsonl"),
  resolve(siteDir, "sample-spans.jsonl"),
);

/* Create dist/burgee-drop.zip with site files at archive root for direct upload to vercel.com/drop. */
execFileSync(
  "python3",
  [
    "-c",
    [
      "import pathlib, sys, zipfile",
      "site = pathlib.Path(sys.argv[1])",
      "out = pathlib.Path(sys.argv[2])",
      "with zipfile.ZipFile(out, 'w', compression=zipfile.ZIP_DEFLATED) as zf:",
      "    for p in sorted(site.iterdir()):",
      "        if p.is_file(): zf.write(p, arcname=p.name)",
    ].join("\n"),
    siteDir,
    resolve(distDir, "burgee-drop.zip"),
  ],
  { stdio: "inherit" },
);
