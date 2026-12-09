import { useState, type FormEvent } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { evaluateTanStackAction } from "../lib/score";

const scoreStepFn = createServerFn({ method: "POST" })
  .validator((data: { command: string }) => data)
  .handler(async ({ data }) => {
    return evaluateTanStackAction({ kind: "execute", command: data.command });
  });

export const Route = createFileRoute("/")({
  component: Home,
});

function Home() {
  const [command, setCommand] = useState("npm test");
  const [result, setResult] = useState<string>("Submit a command to score deterministically on the server.");

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const res = await scoreStepFn({ data: { command } });
    setResult(JSON.stringify(res, null, 2));
  }

  return (
    <main>
      <p>
        <strong>Example integration</strong> — not a core package component.
      </p>
      <h1>burgee TanStack Start Example</h1>
      <p>
        TanStack Start server function calling <code>scoreToolCall</code> from <code>@johndfowler/burgee-core</code>{" "}
        deterministically (no AI model in the gate).
      </p>
      <form onSubmit={onSubmit} style={{ display: "flex", gap: "0.5rem", margin: "1rem 0" }}>
        <input value={command} onChange={(e) => setCommand(e.target.value)} style={{ flex: 1, padding: "0.5rem" }} />
        <button type="submit">Score</button>
      </form>
      <pre style={{ background: "#111", color: "#eee", padding: "1rem", overflow: "auto" }}>{result}</pre>
    </main>
  );
}
