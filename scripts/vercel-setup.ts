import { runVercelSetup } from "./lib/vercel-ops.ts";

const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const dryRun = !apply || args.has("--dry-run");

const result = await runVercelSetup({
  token: process.env.VERCEL_TOKEN,
  teamId: process.env.VERCEL_TEAM_ID,
  dryRun,
});

console.log(JSON.stringify(result, null, 2));
