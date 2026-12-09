import { routes } from "@vercel/config/v1";
import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  framework: "nextjs",
  functions: {
    "app/api/sandbox/run/route.ts": {
      maxDuration: 300,
    },
    "app/api/approvals/route.ts": {
      maxDuration: 300,
    },
    "app/api/explain/route.ts": {
      maxDuration: 60,
    },
    "app/api/queues/decisions/route.ts": {
      maxDuration: 60,
      experimentalTriggers: [
        {
          type: "queue/v2beta",
          topic: "burgee-decisions",
          maxDeliveries: 3,
          retryAfterSeconds: 30,
        },
      ],
    },
  },
  headers: [
    routes.cacheControl("/api/fixture", {
      public: true,
      sMaxAge: "1 hour",
      staleWhileRevalidate: "1 day",
    }),
  ],
};
