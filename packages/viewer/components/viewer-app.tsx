"use client";

import { useState } from "react";
import { scoreToolCall } from "@johndfowler/burgee-core";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Streamdown } from "streamdown";
import type { StoredDecisionEntry } from "@/lib/decision-queue";
import type { ViewerSpanRecord } from "@/lib/sample-spans";
import { DEFAULT_TOKEN_PASS_MODEL, TOKEN_PASS_MODELS } from "@/lib/token-pass-models";

type ViewerProps = {
  initialFlags: {
    remoteScorer: boolean;
    allowAlwaysMode: string;
    sessionBudgetCap: number;
  };
  recordedSpans: ViewerSpanRecord[];
  initialLiveEvents: StoredDecisionEntry[];
};

export function ViewerApp({ initialFlags, recordedSpans, initialLiveEvents }: ViewerProps) {
  const [spans, setSpans] = useState<ViewerSpanRecord[]>(recordedSpans);
  const [liveEvents, setLiveEvents] = useState<StoredDecisionEntry[]>(initialLiveEvents);
  const [spanPaste, setSpanPaste] = useState("");
  const [explainText, setExplainText] = useState("");
  const [explaining, setExplaining] = useState(false);

  const [kind, setKind] = useState<"execute" | "read" | "edit" | "delete" | "fetch" | "switch_mode">("execute");
  const [rawText, setRawText] = useState("cat .env");
  const [localResult, setLocalResult] = useState(() =>
    scoreToolCall({ kind: "execute", title: "cat .env", rawInput: { command: "cat .env" } }, { cwd: "/work/demo" }),
  );
  const [queueStatus, setQueueStatus] = useState("");

  const [hookToken, setHookToken] = useState("");
  const [runId, setRunId] = useState("");
  const [approvalStatus, setApprovalStatus] = useState("");
  const [chatCommand, setChatCommand] = useState("pending");
  const [chatTranscript, setChatTranscript] = useState<string[]>([]);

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

  async function shipLocalDecisionToQueue() {
    setQueueStatus("Shipping zero-content event...");
    const decision = localResult.tier === 1 ? "allow" : localResult.tier === 2 ? "forward" : "deny";
    const res = await fetch("/api/decisions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "decision",
        sessionId: "viewer-demo",
        tool: kind === "execute" ? "shell" : kind,
        kind,
        tier: localResult.tier,
        signals: localResult.signals,
        decision,
        reason: `tier_${localResult.tier}`,
        cost: localResult.tier === 1 ? 1 : localResult.tier === 2 ? 10 : 0,
        spent: localResult.tier === 1 ? 1 : localResult.tier === 2 ? 10 : 0,
        cap: initialFlags.sessionBudgetCap,
        scorer: "local",
        timestamp: new Date().toISOString(),
      }),
    });
    const data = (await res.json()) as { id?: string; error?: string };
    if (!res.ok) {
      setQueueStatus(`Failed: ${data.error ?? res.status}`);
      return;
    }
    setQueueStatus(`Accepted to Vercel Queue (${data.id ?? "queued"})`);
    const refreshed = await fetch("/api/decisions");
    if (refreshed.ok) {
      const json = (await refreshed.json()) as { live?: StoredDecisionEntry[] };
      if (json.live) setLiveEvents(json.live);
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
        parsed.push({
          id: `custom-${parsed.length + 1}`,
          type: "decision",
          source: "manual",
          sessionId: "pasted-trace",
          tool: String(attrs["gen_ai.tool.name"] ?? "tool"),
          kind: String(attrs["burgee.kind"] ?? "unknown"),
          tier: (attrs["burgee.tier"] as 1 | 2 | 3) ?? 2,
          signals: Array.isArray(attrs["burgee.signals"]) ? (attrs["burgee.signals"] as string[]) : [],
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

  async function startTier2Workflow() {
    setApprovalStatus("Starting Workflow SDK approval run...");
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sessionId: "viewer-demo",
        tool: "shell",
        kind: "execute",
        tier: 2,
        signals: ["delete_in_workspace"],
        cost: 10,
        spent: 10,
        cap: initialFlags.sessionBudgetCap,
      }),
    });
    const data = (await res.json()) as { hookToken?: string; runId?: string; credentialSource?: string; error?: string };
    if (!res.ok) {
      setApprovalStatus(`Error: ${data.error ?? res.status}`);
      return;
    }
    setHookToken(data.hookToken ?? "");
    setRunId(data.runId ?? "");
    setApprovalStatus(`Waiting cleanly on hook ${data.hookToken} (${data.credentialSource ?? "hmac"})`);
  }

  async function resolveWorkflow(outcome: "allow_once" | "allow_always" | "reject") {
    if (!hookToken) return;
    const res = await fetch("/api/approvals/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hookToken, outcome, responder: "viewer-ui" }),
    });
    const data = (await res.json()) as { outcome?: string; downgraded?: boolean; error?: string };
    setApprovalStatus(
      res.ok
        ? `Resolved: ${data.outcome}${data.downgraded ? " (downgraded from allow_always by Flags SDK)" : ""}`
        : `Resolve failed: ${data.error ?? res.status}`,
    );
  }

  async function sendWebChatMessage() {
    const body = {
      id: "viewer-chat-1",
      messages: [
        {
          id: `msg-${Date.now()}`,
          role: "user",
          parts: [{ type: "text", text: chatCommand }],
        },
      ],
    };
    const res = await fetch("/api/chat/web", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    setChatTranscript((prev) => [...prev, `You: ${chatCommand}`, `Chat SDK: ${text}`]);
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
          By John D. Fowler. Every blast-radius tier stays 100% deterministic in{" "}
          <code className="burgee-mono">@johndfowler/burgee-core</code>; models only run inside isolated sandboxes or
          explain fixed decisions after code decides.
        </p>
        <div className="burgee-badge-row">
          <span className="burgee-badge">Flag remote-scorer: {String(initialFlags.remoteScorer)}</span>
          <span className="burgee-badge">Flag allow-always-mode: {initialFlags.allowAlwaysMode}</span>
          <span className="burgee-badge">Flag session-budget-cap: {initialFlags.sessionBudgetCap}</span>
        </div>
      </header>

      <Tabs defaultValue="trace">
        <TabsList className="burgee-tabs-list" aria-label="burgee views">
          <TabsTab value="trace">Session Trace Replay</TabsTab>
          <TabsTab value="scorer">Deterministic Scorer &amp; Explain</TabsTab>
          <TabsTab value="approvals">Tier-2 Workflow &amp; Chat SDK</TabsTab>
          <TabsTab value="sandbox">Vercel Sandbox Live Demo</TabsTab>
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
                <span className="burgee-mono">Live queue/session events buffered: {liveEvents.length}</span>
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
              Command or target path (evaluated strictly locally; never sent to any AI model or queue)
              <input
                className="burgee-input burgee-mono"
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
              />
            </label>
            <div className="burgee-row">
              <Button type="button" onClick={evaluateLocalStep}>Score deterministically</Button>
              <Button type="button" className="secondary" onClick={shipLocalDecisionToQueue}>
                Ship fixed codes to Vercel Queue
              </Button>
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
                    cap: initialFlags.sessionBudgetCap,
                  })
                }
              >
                Explain via Streamdown
              </Button>
            </div>
            <pre className={`burgee-card tier-${localResult.tier} burgee-mono`}>
              {JSON.stringify({ tier: localResult.tier, signals: localResult.signals, answers: localResult.answers }, null, 2)}
            </pre>
            {queueStatus ? <p className="burgee-mono">{queueStatus}</p> : null}
          </section>
        </TabsPanel>

        <TabsPanel value="approvals">
          <section className="burgee-card">
            <h2>Durable Tier-2 Workflow Approvals &amp; Vercel Chat SDK</h2>
            <div className="burgee-row">
              <Button type="button" onClick={startTier2Workflow}>Start Tier-2 Workflow</Button>
              <Button type="button" className="secondary" disabled={!hookToken} onClick={() => resolveWorkflow("allow_once")}>
                Allow once
              </Button>
              <Button type="button" className="secondary" disabled={!hookToken} onClick={() => resolveWorkflow("allow_always")}>
                Allow always (policy check)
              </Button>
              <Button type="button" className="secondary" disabled={!hookToken} onClick={() => resolveWorkflow("reject")}>
                Reject
              </Button>
            </div>
            <p className="burgee-mono">Run ID: {runId || "-"} · Hook token: {hookToken || "-"}</p>
            {approvalStatus ? <p className="burgee-mono">{approvalStatus}</p> : null}

            <div className="burgee-card">
              <h3>Chat SDK Reviewer Thread (/api/chat/web)</h3>
              <div className="burgee-row">
                <input
                  className="burgee-input burgee-mono"
                  value={chatCommand}
                  onChange={(e) => setChatCommand(e.target.value)}
                  placeholder="Try: pending, approve <hookToken>, reject <hookToken>"
                />
                <Button type="button" onClick={sendWebChatMessage}>Send to Chat SDK</Button>
              </div>
              {chatTranscript.map((line, i) => (
                <pre key={i} className="burgee-mono">{line}</pre>
              ))}
            </div>
          </section>
        </TabsPanel>

        <TabsPanel value="sandbox">
          <section className="burgee-card">
            <h2>Isolated Vercel Sandbox Demo (fx + burgee)</h2>
            <p>
              Runs <code className="burgee-mono">fx 0.0.19</code> gated by <code className="burgee-mono">burgee</code> inside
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
