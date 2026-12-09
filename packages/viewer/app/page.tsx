import { ViewerApp } from "@/components/viewer-app";
import { resolveViewerFlags } from "@/flags";
import { listRecentDecisions } from "@/lib/decision-queue";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const { remoteScorer, allowAlwaysMode, sessionBudgetCap } = await resolveViewerFlags();
  const decisions = listRecentDecisions();

  return (
    <ViewerApp
      initialFlags={{
        remoteScorer,
        allowAlwaysMode,
        sessionBudgetCap,
      }}
      recordedSpans={decisions.recorded}
      initialLiveEvents={decisions.live}
    />
  );
}
