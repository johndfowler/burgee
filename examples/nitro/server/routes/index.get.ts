import { defineEventHandler, setHeader } from "h3";

export default defineEventHandler((event) => {
  setHeader(event, "content-type", "text/html; charset=utf-8");
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>burgee Nitro Example</title></head>
<body style="font-family:system-ui,sans-serif;max-width:46rem;margin:2rem auto;padding:0 1rem;line-height:1.5">
  <p><strong>Example integration</strong> — not a core package component.</p>
  <h1>burgee Nitro Example</h1>
  <p>Nitro server using the Vercel preset and calling <code>scoreToolCall</code> from <code>@johndfowler/burgee-core</code> at <code>POST /api/score</code>. Scoring is deterministic with zero model calls.</p>
</body>
</html>`;
});
