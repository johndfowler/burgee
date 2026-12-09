/* Optional: write burgee's spans to a local JSON Lines file (--trace-file). Uses the OpenTelemetry SDK's
   BasicTracerProvider and SimpleSpanProcessor with a small exporter that implements the SDK's SpanExporter
   interface. Nothing leaves the machine. For a collector, register your own SDK instead
   (burgee only uses @opentelemetry/api, so any registered provider receives its spans). */
import { appendFileSync } from "node:fs";
import { trace } from "@opentelemetry/api";
import { ExportResultCode, type ExportResult } from "@opentelemetry/core";
import { BasicTracerProvider, SimpleSpanProcessor, type ReadableSpan, type SpanExporter } from "@opentelemetry/sdk-trace-base";

export class JsonLinesSpanExporter implements SpanExporter {
  constructor(private readonly path: string) {}
  export(spans: ReadableSpan[], done: (r: ExportResult) => void): void {
    try {
      for (const s of spans) {
        const ctx = s.spanContext();
        appendFileSync(this.path, JSON.stringify({
          name: s.name, kind: s.kind, traceId: ctx.traceId, spanId: ctx.spanId, parentSpanId: s.parentSpanContext?.spanId,
          start: s.startTime, end: s.endTime, status: s.status, attributes: s.attributes,
        }) + "\n");
      }
      done({ code: ExportResultCode.SUCCESS });
    } catch (error) {
      done({ code: ExportResultCode.FAILED, error: error as Error });
    }
  }
  async shutdown(): Promise<void> {}
}

export function traceToFile(path: string): BasicTracerProvider {
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(new JsonLinesSpanExporter(path))] });
  trace.setGlobalTracerProvider(provider);
  return provider;
}
