// Makes the Docker build context: .image/burgee, a pnpm deploy of @johndfowler/burgee with production dependencies
// only, taken from pnpm-lock.yaml. Build the two packages first (pnpm --filter @johndfowler/burgee-core --filter
// @johndfowler/burgee build). The Dockerfile copies this directory; docker build downloads nothing.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = join(root, ".image", "burgee");
for (const built of ["packages/core/dist/index.js", "packages/proxy/dist/cli.js"]) {
  if (!existsSync(join(root, built))) {
    console.error(`image-context: ${built} is missing; build the packages first`);
    process.exit(1);
  }
}
rmSync(join(root, ".image"), { recursive: true, force: true });
execFileSync("pnpm", ["--filter", "@johndfowler/burgee", "deploy", "--prod", out], { cwd: root, stdio: "inherit" });
if (!existsSync(join(out, "dist", "cli.js"))) {
  console.error("image-context: pnpm deploy wrote no dist/cli.js");
  process.exit(1);
}
console.log(`image-context: ${out}`);
