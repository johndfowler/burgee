import { withWorkflow } from "workflow/next";
import type { NextConfig } from "next";

const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Content-Security-Policy",
    value: [
      "default-src 'self'",
      "script-src 'self' 'unsafe-inline' https://vercel.live https://*.vercel-scripts.com",
      "style-src 'self' 'unsafe-inline' https://vercel.live",
      "img-src 'self' data: blob: https:",
      "font-src 'self' https://vercel.live https://assets.vercel.com",
      "frame-src 'self' https://vercel.live",
      "worker-src 'self' blob:",
      "connect-src 'self' https://vercel.live wss://ws-us3.pusher.com https://mcp.johndfowler.com",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join("; "),
  },
];

const nextConfig: NextConfig = {
  transpilePackages: ["@johndfowler/burgee", "@johndfowler/burgee-core"],
  outputFileTracingIncludes: {
    "/api/sandbox/run": ["./assets/burgee-cli.mjs", "../../packages/viewer/assets/burgee-cli.mjs"],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: SECURITY_HEADERS,
      },
    ];
  },
};

export default withWorkflow(nextConfig);
