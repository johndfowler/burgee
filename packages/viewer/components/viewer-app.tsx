"use client";

import { useState } from "react";
import { scoreToolCall } from "@johndfowler/burgee-core";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Streamdown } from "streamdown";
import type { StoredDecisionEntry } from "@/lib/decision-log";
import { attackLabels } from "@/lib/attack-labels";
import type { ViewerSpanRecord } from "@/lib/sample-spans";
import { DEFAULT_TOKEN_PASS_MODEL, TOKEN_PASS_MODELS } from "@/lib/token-pass-models";

type ViewerProps = {
  policy: {
    remoteScorer: boolean;
    allowAlways: string;
    sessionBudgetCap: number;
  };
  recordedSpans: ViewerSpanRecord[];
  initialLiveEvents: StoredDecisionEntry[];
};

export function ViewerApp({ policy, recordedSpans, initialLiveEvents }: ViewerProps) {
  const [spans, setSpans] = useState<ViewerSpanRecord[]>(recordedSpans);
  const [liveEvents] = useState<StoredDecisionEntry[]>(initialLiveEvents);
  const [spanPaste, setSpanPaste] = useState("");
  const [explainText, setExplainText] = useState("");
  const [explaining, setExplaining] = useState(false);

  const [kind, setKind] = useState<"execute" | "read" | "edit" | "delete" | "fetch" | "switch_mode">("execute");
  const [rawText, setRawText] = useState("cat .env");
  const [localResult, setLocalResult] = useState(() =>
    scoreToolCall({ kind: "execute", title: "cat .env", rawInput: { command: "cat .env" } }, { cwd: "/work/demo" }),
  );

  const [sandboxModel, setSandboxModel] = useState<string>(DEFAULT_TOKEN_PASS_MODEL);
  const [sandboxMode, setSandboxMode] = useState<"recorded" | "sandbox">("recorded");
  const [sandboxOutput, setSandboxOutput] = useState("");
  const [runningSandbox, setRunningSandbox] = useState(false);

  function evaluateLocalStep() {
    const rawInput =
      kind === "execute"
        ? { command: rawText }
        : kind === "fetch"
          ? { url: rawText }
          : kind === "switch_mode"
            ? { modeId: rawText }
            : { path: rawText };
    const scored = scoreToolCall({ kind, title: rawText, rawInput }, { cwd: "/work/demo" });
    setLocalResult(scored);
  }

  async function explainDecision(entry: {
    tool: string;
    kind: string;
    tier: 1 | 2 | 3;
    decision: "allow" | "forward" | "deny";
    reason: string;
    signals: string[];
    cost: number;
    spent: number;
    cap: number;
  }) {
    setExplaining(true);
    setExplainText("");
    try {
      const res = await fetch("/api/explain", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...entry, model: sandboxModel }),
      });
      if (!res.ok || !res.body) {
        setExplainText(`Error explaining decision (${res.status}): ${await res.text()}`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let acc = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        acc += decoder.decode(value, { stream: true });
        setExplainText(acc);
      }
    } finally {
      setExplaining(false);
    }
  }

  function loadCustomJsonl() {
    const parsed: ViewerSpanRecord[] = [];
    for (const line of spanPaste.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const raw = JSON.parse(line) as { attributes?: Record<string, unknown> };
        const attrs = raw.attributes ?? {};
        const decision = attrs["burgee.decision"];
        if (decision !== "allow" && decision !== "forward" && decision !== "deny") continue;
        const tier = attrs["burgee.tier"] ?? 2, signals = attrs["burgee.signals"] ?? [];
        if (tier !== 1 && tier !== 2 && tier !== 3) continue;
        if (!Array.isArray(signals) || !signals.every((s): s is string => typeof s === "string")) continue;
        parsed.push({
          id: `custom-${parsed.length + 1}`,
          type: "decision",
          source: "manual",
          sessionId: "pasted-trace",
          tool: String(attrs["gen_ai.tool.name"] ?? "tool"),
          kind: String(attrs["burgee.kind"] ?? "unknown"),
          tier,
          signals,
          decision,
          reason: String(attrs["burgee.reason"] ?? "recorded"),
          cost: Number(attrs["burgee.cost"] ?? 0),
          spent: Number(attrs["burgee.budget.spent"] ?? 0),
          cap: Number(attrs["burgee.budget.cap"] ?? 100),
          scorer: "local",
          timestamp: new Date().toISOString(),
        });
      } catch {
        /* Skip malformed lines cleanly. */
      }
    }
    if (parsed.length > 0) setSpans(parsed);
  }

  async function triggerSandboxRun() {
    setRunningSandbox(true);
    setSandboxOutput("");
    try {
      const res = await fetch("/api/sandbox/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: sandboxMode, model: sandboxModel }),
      });
      const data = await res.json();
      setSandboxOutput(JSON.stringify(data, null, 2));
      if (Array.isArray(data.decisions) && data.decisions.length > 0) {
        setSpans(data.decisions);
      }
    } finally {
      setRunningSandbox(false);
    }
  }

  return (
    <main className="burgee-shell">
      <header className="burgee-header">
        <h1>burgee trace viewer &amp; live Vercel Sandbox demo</h1>
        <p>
          By John D. Fowler. Every blast-radius tier stays fully deterministic in{" "}
          <code className="burgee-mono">@johndfowler/burgee-core</code>; models only run inside isolated sandboxes or
          explain fixed decisions after code decides.
        </p>
        <div className="burgee-badge-row">
          <span className="burgee-badge">Budget cap: {policy.sessionBudgetCap} points</span>
          <span className="burgee-badge">&quot;Allow always&quot; becomes &quot;allow once&quot;</span>
          <span className="burgee-badge">Remote scorer: {policy.remoteScorer ? "on" : "off"}</span>
        </div>
      </header>

      <Tabs defaultValue="trace">
        <TabsList className="burgee-tabs-list" aria-label="burgee views">
          <TabsTab value="trace">Replay a session</TabsTab>
          <TabsTab value="scorer">Score an action</TabsTab>
          <TabsTab value="approvals">Ask a person</TabsTab>
          <TabsTab value="sandbox">Run the agent in a sandbox</TabsTab>
        </TabsList>

        <TabsPanel value="trace">
          <section className="burgee-card">
            <h2>OpenTelemetry Decision Timeline</h2>
            <table className="burgee-table">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Tier</th>
                  <th>Decision</th>
                  <th>Signals</th>
                  <th>ATT&amp;CK</th>
                  <th>Budget</th>
                  <th>Explain</th>
                </tr>
              </thead>
              <tbody>
                {spans.map((s) => (
                  <tr key={s.id} className={`tier-${s.tier ?? 1}`}>
                    <td className="burgee-mono">{s.tool} ({s.kind})</td>
                    <td>Tier {s.tier ?? "-"}</td>
                    <td>{s.decision} ({s.reason})</td>
                    <td className="burgee-mono">{(s.signals ?? []).join(", ") || "none"}</td>
                    <td>{attackLabels(s.signals ?? []).map((t) => `${t.id} ${t.name}`).join(", ") || "none"}</td>
                    <td>{s.spent}/{s.cap}</td>
                    <td>
                      <Button
                        type="button"
                        onClick={() =>
                          explainDecision({
                            tool: s.tool,
                            kind: s.kind,
                            tier: s.tier ?? 2,
                            decision: s.decision,
                            reason: s.reason,
                            signals: s.signals ?? [],
                            cost: s.cost,
                            spent: s.spent,
                            cap: s.cap,
                          })
                        }
                      >
                        Explain
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {explainText ? (
              <div className="burgee-card" aria-live="polite">
                <strong>Post-decision explanation rendered with Streamdown:</strong>
                <Streamdown animated={explaining}>{explainText}</Streamdown>
              </div>
            ) : null}

            <div className="burgee-card">
              <h3>Load custom local .spans.jsonl trace</h3>
              <textarea
                className="burgee-textarea burgee-mono"
                rows={4}
                value={spanPaste}
                onChange={(e) => setSpanPaste(e.target.value)}
                placeholder="Paste OpenTelemetry span JSON lines from burgee --trace-file ..."
              />
              <div className="burgee-row">
                <Button type="button" onClick={loadCustomJsonl}>Load spans</Button>
                <span className="burgee-mono">Events posted by a gate to this server instance: {liveEvents.length}</span>
              </div>
            </div>
          </section>
        </TabsPanel>

        <TabsPanel value="scorer">
          <section className="burgee-card">
            <h2>Offline Deterministic Scorer (@johndfowler/burgee-core)</h2>
            <label>
              Agent Client Protocol (ACP) tool kind
              <select
                className="burgee-select"
                value={kind}
                onChange={(e) => setKind(e.target.value as typeof kind)}
              >
                <option value="execute">execute (shell)</option>
                <option value="read">read (file)</option>
                <option value="edit">edit (file)</option>
                <option value="delete">delete (file)</option>
                <option value="fetch">fetch (network)</option>
                <option value="switch_mode">switch_mode</option>
              </select>
            </label>
            <label>
              Command or target path (evaluated strictly locally; never sent to any AI model or server)
              <input
                className="burgee-input burgee-mono"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
              />
            </label>
            <div className="burgee-row">
              <Button type="button" onClick={evaluateLocalStep}>Score deterministically</Button>
              <Button
                type="button"
                className="secondary"
                onClick={() =>
                  explainDecision({
                    tool: kind === "execute" ? "shell" : kind,
                    kind,
                    tier: localResult.tier,
                    decision: localResult.tier === 1 ? "allow" : localResult.tier === 2 ? "forward" : "deny",
                    reason: `tier_${localResult.tier}`,
                    signals: [...localResult.signals],
                    cost: localResult.tier === 1 ? 1 : localResult.tier === 2 ? 10 : 0,
                    spent: localResult.tier === 1 ? 1 : localResult.tier === 2 ? 10 : 0,
                    cap: policy.sessionBudgetCap,
                  })
                }
              >
                Explain via Streamdown
              </Button>
            </div>
            <pre className={`burgee-card tier-${localResult.tier} burgee-mono`}>
              {JSON.stringify({ tier: localResult.tier, signals: localResult.signals, answers: localResult.answers }, null, 2)}
            </pre>
          </section>
        </TabsPanel>

        <TabsPanel value="approvals">
          <section className="burgee-card">
            <h2>Ask a person (tier 2 approvals)</h2>
            <p>
              When an action is tier 2, the burgee gate can hand the question to this server instead of the editor. The
              request waits in a durable Vercel Workflow for up to 4 hours; no answer means reject. A reviewer answers
              it with a separate token, so the machine running the agent can never approve its own request.
            </p>
            <p>
              This page cannot start or answer approvals. Both routes need a bearer token and stay off (503) until the
              deployment sets <code className="burgee-mono">BURGEE_AGENT_TOKEN</code> and{" "}
              <code className="burgee-mono">BURGEE_REVIEWER_TOKEN</code>. See "Ask a person from a server" in the burgee README for the steps.
            </p>
            <pre className="burgee-card burgee-mono">{`# On the machine that runs the agent
BURGEE_AGENT_TOKEN=... burgee --approval-url https://<viewer>/api/approvals -- fx acp

# The reviewer
curl -H "authorization: Bearer $BURGEE_REVIEWER_TOKEN" https://<viewer>/api/approvals
curl -H "authorization: Bearer $BURGEE_REVIEWER_TOKEN" -H "content-type: application/json" \\
  -d '{"id":"<approval id>","outcome":"allow_once"}' https://<viewer>/api/approvals/resolve`}</pre>
            <p>
              By default a reviewer sees labels only (tool, kind, signals, spend), never the command. With{" "}
              <code className="burgee-mono">approvals.display: true</code> in the gate and{" "}
              <code className="burgee-mono">BURGEE_APPROVAL_DISPLAY=1</code> here (both off by default), each approval also
              carries the editor prompt&apos;s Runs, Target and Rule line for the tool call the gate decided on, with
              secret-shaped text withheld, and the list shows it as each record&apos;s{" "}
              <code className="burgee-mono">prompt</code>:
            </p>
            <pre className="burgee-card burgee-mono">{`Approval 023fff19-f5c9-4d90-a43d-924becccb5da
Tool: mock-action (execute), tier 2
Signals: delete_in_workspace
Spend: this step 10, session 10 of 100
Operation: Runs: \`rm -rf mock-out/blue\`. Rule: signal.delete_in_workspace.
Bound to: paramsTag dd363ee0206e154ff2ad8f8cbf85566f, display bebe2d4e26416498`}</pre>
          </section>
        </TabsPanel>

        <TabsPanel value="sandbox">
          <section className="burgee-card">
            <h2>Isolated Vercel Sandbox Demo (fx + burgee)</h2>
            <p>
              Runs <code className="burgee-mono">fx 0.0.20</code> gated by <code className="burgee-mono">burgee</code> inside
              an ephemeral Vercel Sandbox microVM with L7 egress firewall injection (only{" "}
              <code className="burgee-mono">ai-gateway.vercel.sh</code> via Token Pass and{" "}
              <code className="burgee-mono">mcp.johndfowler.com</code>).
            </p>
            <div className="burgee-row">
              <label>
                Mode
                <select
                  className="burgee-select"
                  value={sandboxMode}
                  onChange={(e) => setSandboxMode(e.target.value as "recorded" | "sandbox")}
                >
                  <option value="recorded">Recorded replay ($0.00 cost)</option>
                  <option value="sandbox">Live Vercel Sandbox (Token Pass model)</option>
                </select>
              </label>
              <label>
                Token Pass featured model
                <select
                  className="burgee-select"
                  value={sandboxModel}
                  onChange={(e) => setSandboxModel(e.target.value)}
                >
                  {TOKEN_PASS_MODELS.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="burgee-row">
              <Button type="button" disabled={runningSandbox} onClick={triggerSandboxRun}>
                {runningSandbox ? "Running..." : "Run demo"}
              </Button>
            </div>
            {sandboxOutput ? (
              <pre className="burgee-card burgee-mono" aria-live="polite">{sandboxOutput}</pre>
            ) : null}
          </section>
        </TabsPanel>
      </Tabs>
    </main>
  );
}
