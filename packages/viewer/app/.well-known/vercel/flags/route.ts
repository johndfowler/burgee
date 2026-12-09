import { getProviderData as getVercelProviderData } from "@flags-sdk/vercel";
import { createFlagsDiscoveryEndpoint, getProviderData } from "flags/next";
import { viewerFlags } from "@/flags";

export const GET = createFlagsDiscoveryEndpoint(async () => {
  if (
    process.env.FLAGS ||
    process.env.VERCEL_FLAGS_SDK_KEY ||
    process.env.VERCEL_OIDC_TOKEN ||
    process.env.VERCEL === "1"
  ) {
    try {
      return await getVercelProviderData(viewerFlags);
    } catch {
      /* Fall back cleanly to offline declaration metadata when project flags store is unreachable. */
    }
  }
  return getProviderData(viewerFlags);
});
