import "@ui-sdk/core/web.css";
import "streamdown/styles.css";
import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { VercelTelemetry } from "../components/vercel-telemetry";

export const metadata: Metadata = {
  title: "burgee trace viewer and sandbox demo",
  description:
    "Replay OpenTelemetry blast-radius decisions, run deterministic scoring, test durable Workflow SDK tier-2 approvals, and run fx inside an isolated Vercel Sandbox.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <VercelTelemetry />
      </body>
    </html>
  );
}
