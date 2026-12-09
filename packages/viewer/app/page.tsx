import { ViewerApp } from "@/components/viewer-app";
import { listRecentDecisions } from "@/lib/decision-log";
import { VIEWER_POLICY } from "@/lib/sandbox-demo";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const decisions = listRecentDecisions();

  return (
    <ViewerApp
      policy={VIEWER_POLICY}
      recordedSpans={decisions.recorded}
      initialLiveEvents={decisions.live}
    />
  );
}
