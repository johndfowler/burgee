import { vercelAdapter } from "@flags-sdk/vercel";
import { evaluate, flag } from "flags/next";

export type AllowAlwaysMode = "downgrade_to_once" | "honor";

function useVercelFlagsAdapter() {
  return Boolean(
    process.env.FLAGS ||
      process.env.VERCEL_FLAGS_SDK_KEY ||
      process.env.VERCEL_OIDC_TOKEN ||
      process.env.VERCEL === "1",
  );
}

/* Switches viewer policy defaults without redeploying. In Vercel deployments linked to Vercel Flags,
   reads from vercelAdapter() (with Flags Explorer override support); offline falls back cleanly to safe defaults. */
export const remoteScorerFlag = flag<boolean>({
  key: "remote-scorer",
  defaultValue: false,
  description: "Enable optional MCP remote second opinion from mcp.johndfowler.com (strictness-only).",
  options: [
    { value: false, label: "Off (local rules only)" },
    { value: true, label: "On (local rules + remote scorer)" },
  ],
  ...(useVercelFlagsAdapter()
    ? { adapter: vercelAdapter<boolean, Record<string, unknown>>() }
    : { decide: () => false }),
});

export const allowAlwaysModeFlag = flag<AllowAlwaysMode>({
  key: "allow-always-mode",
  defaultValue: "downgrade_to_once",
  description: "Controls whether tier-2 'allow always' answers are downgraded to one-time 'allow once'.",
  options: [
    { value: "downgrade_to_once", label: "Downgrade to allow once (safer default)" },
    { value: "honor", label: "Honor session allow always" },
  ],
  ...(useVercelFlagsAdapter()
    ? { adapter: vercelAdapter<AllowAlwaysMode, Record<string, unknown>>() }
    : { decide: () => "downgrade_to_once" }),
});

export const sessionBudgetCapFlag = flag<number>({
  key: "session-budget-cap",
  defaultValue: 100,
  description: "Session authority budget ceiling (tier 1 costs 1 point, tier 2 costs 10 points).",
  options: [
    { value: 12, label: "Tight (12 points)" },
    { value: 50, label: "Moderate (50 points)" },
    { value: 100, label: "Default (100 points)" },
  ],
  ...(useVercelFlagsAdapter()
    ? { adapter: vercelAdapter<number, Record<string, unknown>>() }
    : { decide: () => 100 }),
});

export const viewerFlags = {
  remoteScorerFlag,
  allowAlwaysModeFlag,
  sessionBudgetCapFlag,
};

export async function resolveViewerFlags(request?: Request): Promise<{
  remoteScorer: boolean;
  allowAlwaysMode: AllowAlwaysMode;
  sessionBudgetCap: number;
}> {
  const mapFlags = {
    remoteScorer: remoteScorerFlag,
    allowAlwaysMode: allowAlwaysModeFlag,
    sessionBudgetCap: sessionBudgetCapFlag,
  };
  if (request) {
    return await evaluate(mapFlags, request);
  }
  try {
    return await evaluate(mapFlags);
  } catch {
    return await evaluate(mapFlags, new Request("http://localhost/"));
  }
}

export async function resolveAllowAlwaysMode(request?: Request): Promise<AllowAlwaysMode> {
  const { allowAlwaysMode } = await resolveViewerFlags(request);
  return allowAlwaysMode;
}
