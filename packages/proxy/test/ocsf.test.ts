/* OCSF output on the event sink (1.0 item 13). Offline: fetch is a stub. */
import { describe, expect, it } from "vitest";
import { httpEventSink, includes, type ExportedEvent } from "../src/event-sink.js";
import { OCSF_VERSION, toOcsf } from "../src/ocsf.js";
import { parseConfig } from "../src/config.js";

const T = "2026-12-14T20:00:00.000Z";
const decision = (over: Partial<Extract<ExportedEvent, { type: "decision" }>> = {}): ExportedEvent => ({
  type: "decision", sessionId: "s1", tool: "execute", kind: "execute", tier: 3, signals: ["secrets"], decision: "deny", reason: "tier3",
  cost: 0, spent: 4, cap: 100, scorer: "local", timestamp: T, ...over,
});
const notice: ExportedEvent = { type: "notice", sessionId: "s1", code: "unasked_action", tool: "read", kind: "read", tier: 3, signals: ["secrets"], action: "halt", timestamp: T };

/* Every key the OCSF record may carry, at any depth. A new key needs this list (and docs/ocsf.md) to change. */
const ALLOWED = new Set(["class_uid", "class_name", "category_uid", "category_name", "activity_id", "activity_name", "type_uid", "type_name", "time", "time_dt",
  "severity_id", "severity", "status_id", "status", "action_id", "action", "disposition_id", "disposition", "is_alert", "metadata", "version", "product", "name",
  "vendor_name", "profiles", "api", "operation", "service", "actor", "app_name", "session", "uid", "src_endpoint", "svc_name", "attacks", "technique", "unmapped",
  "burgee_type", "tier", "signals", "decision", "reason", "cost", "spent", "cap", "scorer", "plan", "person_answer", "agent_hash", "action_class", "rule", "code", "notice_action"]);
const keysOf = (v: unknown, out: string[] = []): string[] => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { out.push(k); keysOf(x, out); }
  return out;
};

describe("toOcsf: OCSF 1.10.0 API Activity", () => {
  it("maps a refused execute step", () => {
    const o = toOcsf(decision(), "1.0.0");
    expect(o).toMatchObject({ class_uid: 6003, category_uid: 6, activity_id: 99, activity_name: "execute", type_uid: 600399, severity_id: 4, action_id: 2, disposition_id: 2, is_alert: true,
      time: Date.parse(T), metadata: { version: OCSF_VERSION, product: { name: "burgee", version: "1.0.0" } }, api: { operation: "execute" }, actor: { session: { uid: "s1" } } });
    expect(o.attacks).toEqual([{ technique: { uid: "T1552.001" } }, { technique: { uid: "T1552.002" } }, { technique: { uid: "T1552.005" } }, { technique: { uid: "T1555.003" } }, { technique: { uid: "T1555.004" } }]);
    expect(o.unmapped).toMatchObject({ burgee_type: "decision", tier: 3, reason: "tier3", decision: "deny" });
  });
  it("maps kinds to activities and tiers to severities", () => {
    expect(toOcsf(decision({ kind: "read", tier: 1, decision: "allow", signals: ["read_only"] }), "1").activity_id).toBe(2);
    expect(toOcsf(decision({ kind: "edit", tier: 1, decision: "allow" }), "1").type_uid).toBe(600303);
    expect(toOcsf(decision({ kind: "delete", tier: 2, decision: "forward" }), "1")).toMatchObject({ activity_id: 4, severity_id: 3 });
    expect(toOcsf(decision({ tier: 1, decision: "allow" }), "1")).toMatchObject({ severity_id: 1, action_id: 1, disposition_id: 1, is_alert: false });
  });
  it("maps a person's answer", () => {
    expect(toOcsf(decision({ tier: 2, decision: "forward", personAnswer: "allow_once" }), "1")).toMatchObject({ action_id: 1, disposition_id: 8 });
    expect(toOcsf(decision({ tier: 2, decision: "forward", personAnswer: "reject" }), "1")).toMatchObject({ action_id: 2, disposition_id: 25 });
    expect(toOcsf(decision({ tier: 2, decision: "forward" }), "1")).toMatchObject({ action_id: 0, disposition_id: 14 });
  });
  it("maps notices", () => {
    expect(toOcsf(notice, "1")).toMatchObject({ action_id: 2, disposition_id: 2, is_alert: true, unmapped: { burgee_type: "notice", code: "unasked_action" } });
    expect(toOcsf({ ...notice, action: "warn" }, "1")).toMatchObject({ action_id: 3, disposition_id: 19 });
  });
  it("carries only the documented keys (no content can be added)", () => {
    for (const e of [decision(), decision({ personAnswer: "allow_always", plan: "in_plan", agentHash: "0123456789abcdef" }), notice]) {
      for (const k of keysOf(toOcsf(e, "1"))) expect(ALLOWED, k).toContain(k);
    }
  });
});

describe("the sink: format and include filter", () => {
  const sent: unknown[] = [];
  const fetchStub = (async (_u: unknown, init: { body: string }) => { sent.push(JSON.parse(init.body)); return new Response("{}"); }) as unknown as typeof fetch;
  it("sends OCSF when asked and burgee's schema by default", async () => {
    sent.length = 0;
    await httpEventSink("https://x.example/e", 1000, fetchStub, "t", { format: "ocsf", productVersion: "1.0.0" })(decision());
    await httpEventSink("https://x.example/e", 1000, fetchStub, "t")(decision());
    expect((sent[0] as { class_uid: number }).class_uid).toBe(6003);
    expect((sent[1] as { type: string }).type).toBe("decision");
  });
  it("filters by decision, tier, and notices", async () => {
    expect(includes(decision({ decision: "allow", tier: 1 }), { decisions: ["deny", "forward"] })).toBe(false);
    expect(includes(decision({ decision: "forward", tier: 2 }), { minTier: 3 })).toBe(false);
    expect(includes(decision({ decision: "deny", tier: undefined }), { minTier: 3 })).toBe(true);
    expect(includes(notice, { notices: false })).toBe(false);
    expect(includes(notice, { decisions: ["deny"] })).toBe(true);
    sent.length = 0;
    await httpEventSink("https://x.example/e", 1000, fetchStub, "t", { include: { minTier: 2 } })(decision({ tier: 1, decision: "allow" }));
    expect(sent).toHaveLength(0);
  });
  it("still refuses content in the event before any format", async () => {
    await expect(httpEventSink("https://x.example/e", 1000, fetchStub, "t", { format: "ocsf" })({ ...decision(), tool: "rm -rf /" } as ExportedEvent)).rejects.toThrow();
  });
});

describe("burgee.json events.format and events.include", () => {
  it("defaults to burgee's schema with no filter", () => {
    const c = parseConfig({ events: { url: "https://x.example/e" } });
    expect(c.events?.format).toBe("burgee");
    expect(c.events?.include).toBeUndefined();
  });
  it("accepts ocsf and a filter, refuses unknown values", () => {
    expect(parseConfig({ events: { url: "https://x.example/e", format: "ocsf", include: { decisions: ["deny"], minTier: 2, notices: true } } }).events?.format).toBe("ocsf");
    expect(() => parseConfig({ events: { url: "https://x.example/e", format: "cef" } })).toThrow();
    expect(() => parseConfig({ events: { url: "https://x.example/e", include: { decisions: ["maybe"] } } })).toThrow();
  });
});

describe("action class and rule (1.0 item 9)", () => {
  it("the sink schema accepts them, and OCSF carries them in unmapped", async () => {
    const { ExportedDecisionSchema } = await import("../src/event-sink.js");
    const e = decision({ actionClass: "forbidden", rule: "signal.secrets" });
    expect(ExportedDecisionSchema.parse(e)).toMatchObject({ actionClass: "forbidden", rule: "signal.secrets" });
    expect(() => ExportedDecisionSchema.parse(decision({ actionClass: "maybe" as never }))).toThrow();
    expect(() => ExportedDecisionSchema.parse(decision({ rule: "signal secrets; rm -rf" }))).toThrow();
    const o = toOcsf(e, "1.0.0") as unknown as { unmapped: Record<string, unknown> };
    expect(o.unmapped).toMatchObject({ action_class: "forbidden", rule: "signal.secrets" });
    for (const k of keysOf(o)) expect(ALLOWED.has(k), k).toBe(true);
  });
});
