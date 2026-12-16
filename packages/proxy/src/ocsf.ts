/* OCSF output for the event sink (events.format: "ocsf"), 1.0 item 13.

   Open Cybersecurity Schema Framework (OCSF) schema 1.10.0 (https://schema.ocsf.io, read 2026-12-14), class API Activity
   (class_uid 6003, category Application Activity, 6) with the security_control profile fields action_id, disposition_id,
   and attacks. Each event is built only from an already-validated ExportedEvent (event-sink.ts), so the same
   zero-content rule holds: fixed labels and numbers, never a command, title, path, or output. The field mapping is
   fixed and documented in docs/ocsf.md; a test pins it.

   burgee's own fields that OCSF has no place for (tier, signals, reason, budget, scorer, plan, the person's answer)
   go in `unmapped`, as the OCSF FAQ advises. */
import { attackOf, type Signal } from "./core/index.js";
import type { ExportedEvent } from "./event-sink.js";

export const OCSF_VERSION = "1.10.0";
const CLASS_UID = 6003;
const CATEGORY_UID = 6;

/* Tool kind to API Activity activity_id. Anything that is not a plain create/read/update/delete is 99 Other. */
const ACTIVITY: Record<string, [number, string]> = {
  read: [2, "Read"], search: [2, "Read"], fetch: [2, "Read"], edit: [3, "Update"], move: [3, "Update"], delete: [4, "Delete"],
};
const SEVERITY: Record<number, [number, string]> = { 1: [1, "Informational"], 2: [3, "Medium"], 3: [4, "High"] };

export type OcsfEvent = Record<string, unknown>;

function outcome(e: ExportedEvent): { action_id: number; action: string; disposition_id: number; disposition: string } {
  if (e.type === "notice") {
    if (e.action === "warn" || e.action === undefined) return { action_id: 3, action: "Observed", disposition_id: 19, disposition: "Alert" };
    return { action_id: 2, action: "Denied", disposition_id: 2, disposition: "Blocked" };
  }
  if (e.decision === "allow") return { action_id: 1, action: "Allowed", disposition_id: 1, disposition: "Allowed" };
  if (e.decision === "deny") return { action_id: 2, action: "Denied", disposition_id: 2, disposition: "Blocked" };
  /* forward: a person was asked. */
  if (e.personAnswer === "allow_once" || e.personAnswer === "allow_always" || e.personAnswer === "allow_always_downgraded") return { action_id: 1, action: "Allowed", disposition_id: 8, disposition: "Approved" };
  if (e.personAnswer) return { action_id: 2, action: "Denied", disposition_id: 25, disposition: "Rejected" };
  return { action_id: 0, action: "Unknown", disposition_id: 14, disposition: "Delayed" };
}

/* One validated event as an OCSF API Activity record. productVersion is burgee's version. */
export function toOcsf(e: ExportedEvent, productVersion: string): OcsfEvent {
  const kind = e.kind ?? "other";
  const [activity_id, activity_name] = ACTIVITY[kind] ?? [99, kind];
  const [severity_id, severity] = e.tier ? SEVERITY[e.tier]! : [0, "Unknown"];
  const time = Date.parse(e.timestamp);
  const signals = (e.signals ?? []) as Signal[];
  const attacks = attackOf(signals).map((uid) => ({ technique: { uid } }));
  const o = outcome(e);
  const unmapped: Record<string, unknown> = e.type === "decision"
    ? { burgee_type: "decision", tier: e.tier, signals: e.signals, decision: e.decision, reason: e.reason, cost: e.cost, spent: e.spent, cap: e.cap, scorer: e.scorer,
        ...(e.plan ? { plan: e.plan } : {}), ...(e.personAnswer ? { person_answer: e.personAnswer } : {}), ...(e.agentHash ? { agent_hash: e.agentHash } : {}),
        ...(e.actionClass ? { action_class: e.actionClass } : {}), ...(e.rule ? { rule: e.rule } : {}) }
    : { burgee_type: "notice", code: e.code, tier: e.tier, signals: e.signals, notice_action: e.action, pressure: e.pressure, spent: e.spent, cap: e.cap, credential: e.credential, turn: e.turn, unresolved: e.unresolved,
        mcp_change: e.mcpChange, mcp_server: e.server, mcp_tool: e.mcpTool, budget_problem: e.budgetProblem };
  for (const k of Object.keys(unmapped)) if (unmapped[k] === undefined) delete unmapped[k];
  return {
    class_uid: CLASS_UID, class_name: "API Activity", category_uid: CATEGORY_UID, category_name: "Application Activity",
    activity_id, activity_name, type_uid: CLASS_UID * 100 + activity_id, type_name: `API Activity: ${activity_id === 99 ? "Other" : activity_name}`,
    time, time_dt: e.timestamp, severity_id, severity,
    status_id: 0, status: "Unknown",
    ...o,
    is_alert: o.action_id === 2 || e.type === "notice",
    metadata: { version: OCSF_VERSION, product: { name: "burgee", vendor_name: "burgee", version: productVersion }, profiles: ["security_control"] },
    api: { operation: e.tool ?? kind, service: { name: "Agent Client Protocol" } },
    actor: { app_name: "burgee", session: { uid: e.sessionId } },
    src_endpoint: { svc_name: "burgee" },
    ...(attacks.length ? { attacks } : {}),
    unmapped,
  };
}
