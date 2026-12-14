import { trace, type Attributes, type Span, SpanStatusCode } from "@opentelemetry/api";
import { metric } from "@vercel/functions";

const tracer = trace.getTracer("burgee-viewer", "0.10.0");

/* Emit custom metrics via @vercel/functions metric() with bounded attributes only (zero free-text secrets/commands). */
export function recordMetric(name: string, value = 1, tags: Record<string, string> = {}): void {
  try {
    metric(name, value, tags);
  } catch {
    /* Metrics never break request flow outside Vercel runtime. */
  }
}

export async function withViewerSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  return await tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.name : "error",
      });
      throw error;
    } finally {
      span.end();
    }
  });
}
