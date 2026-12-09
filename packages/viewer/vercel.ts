import { routes } from "@vercel/config/v1";
import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  framework: "nextjs",
  functions: {
    "app/api/sandbox/run/route.ts": {
      maxDuration: 300,
    },
    "app/api/explain/route.ts": {
      maxDuration: 60,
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
