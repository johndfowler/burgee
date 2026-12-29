<script lang="ts">
  let command = $state("npm test");
  let output = $state<string>("Submit an action to score deterministically.");

  async function scoreStep(e: SubmitEvent) {
    e.preventDefault();
    const res = await fetch("/api/score", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "execute", command }),
    });
    output = JSON.stringify(await res.json(), null, 2);
  }
</script>

<main style="font-family: system-ui, sans-serif; max-width: 46rem; margin: 2rem auto; padding: 0 1rem;">
  <p><strong>Example integration</strong> — not a core package component.</p>
  <h1>burgee SvelteKit Example</h1>
  <p>Deterministic scoring via <code>@johndfowler/burgee-core</code> on SvelteKit (no AI model in the gate).</p>
  <form onsubmit={scoreStep} style="display:flex;gap:0.5rem;margin:1rem 0;">
    <input aria-label="Command to score" bind:value={command} style="min-width:0;flex:1;padding:0.5rem;" />
    <button type="submit">Score</button>
  </form>
  <pre role="region" aria-label="Score result" tabindex="0" style="background:#111;color:#eee;padding:1rem;overflow:auto;">{output}</pre>
</main>
