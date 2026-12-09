import { send } from "@vercel/queue";
import { ExportedEventSchema, type ExportedEvent } from "@johndfowler/burgee";
import { recordMetric } from "./metrics";
import { SAMPLE_RECORDED_SPANS, type ViewerSpanRecord } from "./sample-spans";

export const BURGEE_DECISIONS_TOPIC = "burgee-decisions";

export type StoredDecisionEntry = {
  id: string;
  event: ExportedEvent;
  source: ViewerSpanRecord["source"] | "queue-consumer";
  deliveredAt?: string;
  deliveryCount?: number;
};

/* Bounded per-instance recent buffer for immediate replay; durable delivery flows through Vercel Queues. */
const globalStore = globalThis as typeof globalThis & {
  __burgeeViewerEvents?: StoredDecisionEntry[];
  __burgeeDeliveredIds?: Set<string>;
};

const recentEvents: StoredDecisionEntry[] = (globalStore.__burgeeViewerEvents ??= []);
const deliveredIds: Set<string> = (globalStore.__burgeeDeliveredIds ??= new Set<string>());

export function appendDecisionEvent(
  raw: unknown,
  source: StoredDecisionEntry["source"] = "manual",
  meta?: { messageId?: string; deliveryCount?: number },
): StoredDecisionEntry {
  const event = ExportedEventSchema.parse(raw);
  const id = meta?.messageId ?? `${event.sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  if (meta?.messageId && deliveredIds.has(meta.messageId)) {
    const existing = recentEvents.find((item) => item.id === meta.messageId);
    if (existing) return existing;
  }
  if (meta?.messageId) {
    deliveredIds.add(meta.messageId);
  }

  const entry: StoredDecisionEntry = {
    id,
    event,
    source,
    ...(meta ? { deliveredAt: new Date().toISOString(), deliveryCount: meta.deliveryCount ?? 1 } : {}),
  };

  recentEvents.unshift(entry);
  if (recentEvents.length > 200) {
    recentEvents.length = 200;
  }

  recordMetric("burgee.event.recorded", 1, {
    type: event.type,
    source,
    tier: event.tier ? String(event.tier) : "none",
  });

  return entry;
}

export async function publishDecisionEvent(raw: unknown): Promise<{
  queued: boolean;
  messageId?: string;
  entry: StoredDecisionEntry;
}> {
  const event = ExportedEventSchema.parse(raw);
  const entry = appendDecisionEvent(event, "manual");
  try {
    const { messageId } = await send(BURGEE_DECISIONS_TOPIC, event, {
      retentionSeconds: 86_400,
      idempotencyKey: entry.id,
      headers: { "x-burgee-session": event.sessionId },
    });
    recordMetric("burgee.queue.published", 1, { topic: BURGEE_DECISIONS_TOPIC });
    return { queued: true, messageId: messageId ?? undefined, entry };
  } catch {
    /* When running offline without Vercel Queues OIDC/credentials, keep the local validated entry. */
    return { queued: false, entry };
  }
}

export function listRecentDecisions(): {
  recorded: ViewerSpanRecord[];
  live: StoredDecisionEntry[];
} {
  return {
    recorded: SAMPLE_RECORDED_SPANS,
    live: [...recentEvents],
  };
}
