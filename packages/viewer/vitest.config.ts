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
    server: {
      deps: {
        inline: ["flags", "@flags-sdk/vercel"],
      },
    },
  },
});
