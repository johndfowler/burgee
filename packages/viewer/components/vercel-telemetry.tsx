"use client";

import { Analytics } from "@vercel/analytics/next";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { redactTelemetryEvent } from "../lib/browser-telemetry";

export function VercelTelemetry() {
  return (
    <>
      <Analytics beforeSend={redactTelemetryEvent} />
      <SpeedInsights beforeSend={redactTelemetryEvent} />
    </>
  );
}
