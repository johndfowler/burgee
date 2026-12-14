// Writes (--write) or checks burgee.schema.json, the published JSON Schema of burgee.json, from the built gate's
// configJsonSchema(). Build packages/proxy first. A test (packages/proxy/test/config-schema.test.ts) runs the check.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { configJsonSchema } = await import(join(ROOT, "packages/proxy/dist/config.js"));
const text = JSON.stringify(configJsonSchema(), null, 2) + "\n";
const file = join(ROOT, "burgee.schema.json");
if (process.argv.includes("--write")) { writeFileSync(file, text); process.stdout.write("burgee.schema.json written\n"); }
else if (readFileSync(file, "utf8") !== text) { process.stderr.write("burgee.schema.json is out of date: run node scripts/config-schema.mjs --write\n"); process.exit(1); }
else process.stdout.write("burgee.schema.json up to date\n");
