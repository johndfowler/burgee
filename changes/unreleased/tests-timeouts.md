---
section: Tests
---
- **`pnpm test` no longer goes red on a slow or loaded machine for want of time.** Tests that start the command line tool or run the whole drill used vitest's 5 s default (30 s in the viewer); on a loaded laptop 14 of them timed out with no assertion failure. The default is now 60 s in `core`, `proxy`, and `drop`, and 120 s in the viewer; a test that needs less still sets its own. Found by the newcomer smoke test (2026-12-17, B3).
