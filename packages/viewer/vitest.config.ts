import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "."),
      "next/headers": resolve(import.meta.dirname, "node_modules/next/headers.js"),
      "next/navigation": resolve(import.meta.dirname, "node_modules/next/navigation.js"),
      "next/cache": resolve(import.meta.dirname, "node_modules/next/cache.js"),
      "next/server": resolve(import.meta.dirname, "node_modules/next/server.js"),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
    /* Route tests import Next.js and the Workflow SDK on first use; a cold import took 5.2 s on a
       slow machine against the 5 s default, and two passed 30 s on a loaded laptop (smoke test, 2026-12-17). */
    testTimeout: 120_000,
  },
});
