/**
 * OpenTelemetry tracing -> Tempo (OTLP over HTTP).
 * The endpoint comes from OTEL_EXPORTER_OTLP_ENDPOINT (e.g. http://tempo:4318).
 * Trace context is carried across NATS in message headers (W3C `traceparent`),
 * so one trace covers: GraphQL mutation -> event published -> projector updates the read model.
 */
import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
} from "@opentelemetry/api";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { headers as natsHeaders, type MsgHdrs } from "nats";

const serviceName = process.env.SERVICE_NAME ?? "werkstatt";

const sdk = new NodeSDK({
  serviceName,
  traceExporter: new OTLPTraceExporter(),
  instrumentations: [],
});
sdk.start();
process.once("beforeExit", () => void sdk.shutdown());

export const tracer = trace.getTracer("werkstatt");
export { SpanKind };

/** Runs `fn` inside a new active span; records errors and ends the span. */
export async function withSpan<T>(
  name: string,
  attributes: Attributes,
  fn: (span: Span) => Promise<T>,
  options: { kind?: SpanKind; parent?: Context } = {},
): Promise<T> {
  const parent = options.parent ?? context.active();
  return tracer.startActiveSpan(name, { kind: options.kind ?? SpanKind.INTERNAL, attributes }, parent, async (span) => {
    try {
      return await fn(span);
    } catch (err) {
      span.recordException(err as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (err as Error).message });
      throw err;
    } finally {
      span.end();
    }
  });
}

/** NATS headers carrying the current trace context (for publish). */
export function traceHeaders(): MsgHdrs {
  const h = natsHeaders();
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  for (const [k, v] of Object.entries(carrier)) h.set(k, v);
  return h;
}

/** Restores the trace context a publisher put into NATS headers. */
export function contextFromHeaders(h: MsgHdrs | undefined): Context {
  const carrier: Record<string, string> = {};
  for (const key of ["traceparent", "tracestate"]) {
    const v = h?.get(key);
    if (v) carrier[key] = v;
  }
  return propagation.extract(context.active(), carrier);
}

/** trace_id / span_id for log lines, so Grafana can jump from a log to its trace. */
export function currentTraceIds(): { trace_id?: string; span_id?: string } {
  const span = trace.getActiveSpan();
  if (!span) return {};
  const { traceId, spanId } = span.spanContext();
  return { trace_id: traceId, span_id: spanId };
}
