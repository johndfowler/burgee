<script setup lang="ts">
import { ref } from "vue";

const command = ref("npm test");
const output = ref("Submit an action to score deterministically.");

async function scoreStep() {
  const res = await fetch("/api/score", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "execute", command: command.value }),
  });
  output.value = JSON.stringify(await res.json(), null, 2);
}
</script>

<template>
  <main style="font-family: system-ui, sans-serif; max-width: 46rem; margin: 2rem auto; padding: 0 1rem;">
    <p><strong>Example integration</strong> — not a core package component.</p>
    <h1>burgee Nuxt Example</h1>
    <p>Deterministic scoring via <code>@johndfowler/burgee-core</code> on Nuxt 4 (no AI model in the gate).</p>
    <form @submit.prevent="scoreStep" style="display:flex;gap:0.5rem;margin:1rem 0;">
      <input v-model="command" style="flex:1;padding:0.5rem;" />
      <button type="submit">Score</button>
    </form>
    <pre style="background:#111;color:#eee;padding:1rem;overflow:auto;">{{ output }}</pre>
  </main>
</template>
