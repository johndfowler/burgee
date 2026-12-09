import { otel } from "eve/instrumentation/otel";

/* Emits bounded OpenTelemetry SERVER spans for each MCP channel request without recording
   arguments, outputs, user agents, or IP addresses. */
export default otel({
  traceChannelRequests: true,
  tracePolicy: () => ({ emit: true, recordInputs: false, recordOutputs: false }),
});
