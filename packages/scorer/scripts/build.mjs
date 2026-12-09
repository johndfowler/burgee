import { spawnSync } from "node:child_process";

const major = Number(process.versions.node.split(".")[0]);
if (major >= 24) {
  const res = spawnSync(process.execPath, ["./node_modules/eve/bin/eve.js", "build"], { stdio: "inherit" });
  process.exit(res.status ?? 1);
}

process.stderr.write(
  `[burgee-scorer] Node ${process.version} detected; eve build requires Node >=24, running tsc --noEmit verification instead.\n`,
);
const tsc = spawnSync(process.execPath, ["./node_modules/typescript/bin/tsc", "--noEmit"], { stdio: "inherit" });
process.exit(tsc.status ?? 1);
