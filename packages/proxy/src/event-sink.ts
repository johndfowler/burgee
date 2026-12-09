/* Optional non-blocking shipper for decision and notice telemetry off the hot path (for example into Vercel Queues).
   Strict zero-content guarantee: validates an explicit closed set of fields (fixed codes and numbers only)
   so commands, titles, file paths, and agent outputs can never leave the machine through the sink. */
import { z } from "zod";
import type { Signal } from "./core/index.js";

const SafeLabel = z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/);

export const ExportedDecisionSchema = z.strictObject({
  type: z.literal("decision"),
  sessionId: SafeLabel,
  tool: SafeLabel,
  kind: SafeLabel,
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  signals: z.array(SafeLabel).max(32).optional(),
  decision: z.enum(["allow", "forward", "deny"]),
  reason: SafeLabel,
  cost: z.number().int().min(0),
  spent: z.number().int().min(0),
  cap: z.number().int().min(0),
  scorer: z.enum(["local", "remote", "remote_fallback", "none"]),
  personAnswer: z.enum(["allow_once", "allow_always", "allow_always_downgraded", "reject", "cancelled", "error"]).optional(),
  timestamp: z.string().datetime(),
});

export const ExportedNoticeSchema = z.strictObject({
  type: z.literal("notice"),
  sessionId: SafeLabel,
  code: z.enum(["unasked_action", "full_access_refused", "session_halted"]),
  tool: SafeLabel.optional(),
  kind: SafeLabel.optional(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
  signals: z.array(SafeLabel).max(32).optional(),
  action: z.enum(["warn", "halt", "refuse"]).optional(),
  timestamp: z.string().datetime(),
});

export const ExportedEventSchema = z.discriminatedUnion("type", [ExportedDecisionSchema, ExportedNoticeSchema]);

export type ExportedDecisionEvent = z.infer<typeof ExportedDecisionSchema>;
export type ExportedNoticeEvent = z.infer<typeof ExportedNoticeSchema>;
export type ExportedEvent = z.infer<typeof ExportedEventSchema>;

export type EventSink = (event: ExportedEvent) => void | Promise<void>;

export function sanitizeSessionId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.:-]/g, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "session";
}

export function httpEventSink(url: string, timeoutMs = 2000, fetchImpl: typeof fetch = fetch): EventSink {
  return async (event) => {
    const safe = ExportedEventSchema.parse(event);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(safe),
        signal: controller.signal,
      });
    } catch {
      /* Telemetry never blocks or fails the gate. */
    } finally {
      clearTimeout(timer);
    }
  };
}

export function remoteApprovalHandler(
  url: string,
  timeoutMs = 14_400_000,
  fetchImpl: typeof fetch = fetch,
): (prompt: {
  sessionId: string;
  tool: string;
  kind: string;
  tier: 1 | 2 | 3;
  signals: readonly Signal[];
  cost: number;
  spent: number;
  cap: number;
}) => Promise<"allow_once" | "allow_always" | "reject" | "cancelled"> {
  return async (prompt) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          sessionId: sanitizeSessionId(prompt.sessionId),
          tool: prompt.tool,
          kind: prompt.kind,
          tier: prompt.tier,
          signals: [...prompt.signals],
          cost: prompt.cost,
          spent: prompt.spent,
          cap: prompt.cap,
        }),
        signal: controller.signal,
      });
      if (!res.ok) return "reject";
      const data = (await res.json()) as { outcome?: unknown };
      if (data.outcome === "allow_once" || data.outcome === "allow_always" || data.outcome === "reject" || data.outcome === "cancelled") {
        return data.outcome;
      }
      return "reject";
    } catch {
      return "reject";
    } finally {
      clearTimeout(timer);
    }
  };
}
