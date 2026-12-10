import { randomUUID } from "node:crypto";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import { recordMetric } from "./metrics";

/* The only body an unexpected failure ever returns. */
export const INTERNAL_ERROR = "internal error";

/* Unexpected server failure: the caller gets a generic 500 and an opaque request id; the real error
   goes to the server log only, keyed by that id. Caller mistakes (bad input, live mode off, daily cap)
   keep their own fixed 4xx messages and never come through here. */
export function internalErrorResponse(
  route: string,
  err: unknown,
  headers: Record<string, string> = {},
): Response {
  const requestId = randomUUID();
  console.error(`[burgee] ${route} failed`, { requestId, error: err });
  trace.getActiveSpan()?.setStatus({
    code: SpanStatusCode.ERROR,
    message: err instanceof Error ? err.name : "error",
  });
  recordMetric("burgee.viewer.internal_error", 1, { route });
  return Response.json(
    { error: INTERNAL_ERROR, requestId },
    { status: 500, headers: { ...headers, "x-request-id": requestId } },
  );
}
