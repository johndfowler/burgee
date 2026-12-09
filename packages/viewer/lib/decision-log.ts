import { ExportedEventSchema, type ExportedEvent } from "@johndfowler/burgee";
import { recordMetric } from "./metrics";
import { SAMPLE_RECORDED_SPANS, type ViewerSpanRecord } from "./sample-spans";

export type StoredDecisionEntry = {
  id: string;
  event: ExportedEvent;
  source: ViewerSpanRecord["source"];
};

/* Recent decision and notice events for the timeline. Each event is stored once.
   This list lives in the memory of one server instance: it is a short demo buffer,
   not an audit log. Restarts and other instances do not share it. */
const globalStore = globalThis as typeof globalThis & {
  __burgeeViewerEvents?: StoredDecisionEntry[];
};

const recentEvents: StoredDecisionEntry[] = (globalStore.__burgeeViewerEvents ??= []);
const MAX_EVENTS = 200;

export function appendDecisionEvent(
  raw: unknown,
  source: StoredDecisionEntry["source"] = "manual",
): StoredDecisionEntry {
  const event = ExportedEventSchema.parse(raw);
  const entry: StoredDecisionEntry = {
    id: `${event.sessionId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    event,
    source,
  };

  recentEvents.unshift(entry);
  if (recentEvents.length > MAX_EVENTS) {
    recentEvents.length = MAX_EVENTS;
  }

  recordMetric("burgee.event.recorded", 1, {
    type: event.type,
    source,
    tier: event.tier ? String(event.tier) : "none",
  });

  return entry;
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
