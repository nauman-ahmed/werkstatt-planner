/**
 * Projector service (read side of CQRS).
 * Reads every event from the JetStream stream with a durable consumer and keeps the
 * `appointments_view` KV bucket up to date. Delivery is at-least-once, so the projection
 * is idempotent: each view stores the stream sequence it has applied (`version`).
 *
 * Set REBUILD=true to wipe the read model and rebuild it by replaying the whole event log.
 */
import { AckPolicy, DeliverPolicy, nanos, StringCodec, type JsMsg } from "nats";
import { project, type AppointmentView } from "../domain/readModel.js";
import { jc } from "../infra/eventStore.js";
import { logger } from "../infra/logger.js";
import { eventsProjected, eventsSkipped, projectionLag, startMetricsServer } from "../infra/metrics.js";
import { connectNats, EVENT_SUBJECT_PREFIX, PROJECTED_SUBJECT_PREFIX, STREAM } from "../infra/nats.js";
import { contextFromHeaders, SpanKind, withSpan } from "../infra/tracing.js";

const DURABLE = "projector";
const sc = StringCodec();

const nats = await connectNats();
startMetricsServer(Number(process.env.METRICS_PORT ?? 9465));

if (process.env.REBUILD === "true") {
  logger.warn("REBUILD=true: wiping read model and replaying all events");
  const keys: string[] = [];
  for await (const key of await nats.views.keys()) keys.push(key); // collect first, then purge
  await Promise.all(keys.map((k) => nats.views.purge(k)));
  logger.warn({ purged: keys.length }, "read model wiped");
  await nats.jsm.consumers.delete(STREAM, DURABLE).catch(() => undefined);
}

try {
  await nats.jsm.consumers.info(STREAM, DURABLE);
} catch {
  await nats.jsm.consumers.add(STREAM, {
    durable_name: DURABLE,
    ack_policy: AckPolicy.Explicit,
    deliver_policy: DeliverPolicy.All,
    filter_subject: `${EVENT_SUBJECT_PREFIX}.>`,
    ack_wait: nanos(30_000),
    max_deliver: 10,
  });
  logger.info({ durable: DURABLE }, "created durable consumer");
}

const consumer = await nats.js.consumers.get(STREAM, DURABLE);
const messages = await consumer.consume({ max_messages: 100 });
logger.info("projector running");

process.on("SIGTERM", async () => {
  messages.stop();
  await nats.nc.drain();
  process.exit(0);
});

for await (const m of messages) {
  // Continue the trace started by the API (trace context travels in the NATS headers).
  await withSpan(
    "project appointments.events",
    { "messaging.system": "nats", "messaging.destination": m.subject, "stream.seq": m.seq, redelivered: m.redelivered },
    () => handleMessage(m),
    { kind: SpanKind.CONSUMER, parent: contextFromHeaders(m.headers) },
  ).catch(() => undefined); // already logged + nak'ed
}

async function handleMessage(m: JsMsg) {
  const log = logger.child({ seq: m.seq, redelivered: m.redelivered });
  try {
    const event = jc.decode(m.data);
    const entry = await withSpan("kv.get view", {}, () => nats.views.get(event.appointmentId));
    const current = entry?.operation === "PUT" ? entry.json<AppointmentView>() : undefined;

    const next = project(current, event, m.seq);
    if (!next) {
      eventsSkipped.inc();
      log.debug({ type: event.type }, "already applied, skipping");
      m.ack();
      return;
    }

    await withSpan("kv.put view", { "view.version": next.version }, () =>
      nats.views.put(next.id, JSON.stringify(next)),
    );
    // Tell live clients (GraphQL subscription) that the read model changed.
    nats.nc.publish(`${PROJECTED_SUBJECT_PREFIX}.${next.id}`, sc.encode(JSON.stringify(next)));
    m.ack();

    eventsProjected.inc({ type: event.type });
    if (!m.redelivered) projectionLag.observe((Date.now() - Date.parse(event.occurredAt)) / 1000);
    log.info({ type: event.type, appointmentId: next.id, status: next.status }, "projected");
  } catch (err) {
    log.error({ err }, "projection failed, will be redelivered");
    m.nak(1000);
    throw err;
  }
}
