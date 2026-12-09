import { readFileSync } from "node:fs";
import { trace } from "@opentelemetry/api";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import type { AnyMessage, Stream } from "@agentclientprotocol/sdk";

export const exporter = new InMemorySpanExporter();
trace.setGlobalTracerProvider(new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] }));

export function fixture(name: string): Array<{ dir: string; msg: any }> {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
}

/* One end of an in-memory ACP connection: `stream` goes to the gate; we push/read on the other end. */
export function pipe() {
  const toGate = new TransformStream<AnyMessage, AnyMessage>();
  const fromGate = new TransformStream<AnyMessage, AnyMessage>();
  const stream: Stream = { readable: toGate.readable, writable: fromGate.writable };
  const w = toGate.writable.getWriter();
  const out: AnyMessage[] = [];
  const waiters: Array<() => void> = [];
  (async () => { for await (const m of fromGate.readable as any) { out.push(m); waiters.splice(0).forEach((f) => f()); } })();
  return {
    stream, out,
    send: (m: AnyMessage) => w.write(m),
    close: () => w.close(),
    async until(pred: (m: AnyMessage) => boolean, ms = 2000): Promise<AnyMessage> {
      const start = Date.now();
      for (;;) {
        const hit = out.find(pred);
        if (hit) return hit;
        if (Date.now() - start > ms) throw new Error("timeout waiting for message");
        await new Promise<void>((r) => { waiters.push(r); setTimeout(r, 50); });
      }
    },
  };
}
