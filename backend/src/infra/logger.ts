import { pino } from "pino";
import { currentTraceIds } from "./tracing.js";

/**
 * Structured JSON logs on stdout. Grafana Alloy ships them to Loki.
 * Every line logged inside a span gets trace_id/span_id (log -> trace correlation).
 */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: process.env.SERVICE_NAME ?? "werkstatt" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: { level: (label) => ({ level: label }) },
  mixin: () => currentTraceIds(),
});
