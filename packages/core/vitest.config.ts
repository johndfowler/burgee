import { defineConfig } from "vitest/config";
/* Tests that start the command line tool or run the whole drill take seconds on a loaded laptop; vitest's 5 s default
   failed 14 of them with no assertion failure (newcomer smoke test, 2026-12-17). A test that needs less sets its own. */
export default defineConfig({ test: { include: ["test/**/*.test.ts"], fileParallelism: false, testTimeout: 60_000, hookTimeout: 60_000 } });
