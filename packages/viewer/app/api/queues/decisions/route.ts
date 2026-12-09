import { handleCallback } from "@vercel/queue";
import { ExportedEventSchema } from "@johndfowler/burgee";
import { appendDecisionEvent } from "@/lib/decision-queue";
import { recordMetric } from "@/lib/metrics";

export const POST = handleCallback(
  async (message, metadata) => {
    const validated = ExportedEventSchema.parse(message);
    appendDecisionEvent(validated, "queue-consumer", {
      messageId: metadata.messageId,
      deliveryCount: metadata.deliveryCount,
    });
    recordMetric("burgee.queue.consumed", 1, {
      topic: metadata.topicName,
      delivery: String(metadata.deliveryCount),
    });
  },
  {
    retry: (_error, metadata) => {
      if (metadata.deliveryCount >= 3) {
        return { acknowledge: true };
      }
      return { afterSeconds: Math.min(60, 2 ** metadata.deliveryCount * 5) };
    },
  },
);
