export * from "./core/index.js";
export { runGate, type GateOptions, type GateEvent, type GateNotice, type ApprovalPrompt, type ApprovalOutcome } from "./proxy.js";
export { loadConfig, parseConfig, skipsPermissions, ConfigSchema, DEFAULT_REMOTE_URL, type GateConfig } from "./config.js";
export { remoteScorer, PINNED_SCORE_ACTION, type RemoteScorer } from "./remote.js";
export { JsonLinesSpanExporter, traceToFile } from "./trace-file.js";
export { TRACER_NAME, VERSION } from "./telemetry.js";
export {
  ExportedDecisionSchema,
  ExportedNoticeSchema,
  ExportedEventSchema,
  httpEventSink,
  remoteApprovalHandler,
  sanitizeSessionId,
  type EventSink,
  type ExportedDecisionEvent,
  type ExportedNoticeEvent,
  type ExportedEvent,
} from "./event-sink.js";
