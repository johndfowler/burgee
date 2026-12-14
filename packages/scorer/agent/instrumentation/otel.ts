import { otel } from "eve/instrumentation/otel";

/* Emits one OpenTelemetry SERVER span per channel request (agent.channel.request), with tool
   arguments and outputs never recorded. The span still carries the request's route, method, status,
   host, and the http.user_agent header, which the Vercel OpenTelemetry layer inside eve adds; no IP
   address. eve also opens execute_tool score_action around each call; score_action adds one child span,
   burgee score, with the tier and top score only (lib/mcp-otel.ts).
   Spans go to Vercel Tracing under the service name burgee-scorer when the project has a sampling rule. */
export default otel({
  traceChannelRequests: true,
  tracePolicy: () => ({ emit: true, recordInputs: false, recordOutputs: false }),
});
