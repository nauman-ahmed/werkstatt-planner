import { JSONCodec } from "nats";
import type { AppointmentEvent } from "../domain/appointment.js";
import { eventSubject, STREAM, type Nats } from "./nats.js";
import { SpanKind, traceHeaders, withSpan } from "./tracing.js";

export const jc = JSONCodec<AppointmentEvent>();

export interface StoredEvent {
  seq: number;
  event: AppointmentEvent;
}

export class ConcurrencyError extends Error {}

function apiErrCode(err: unknown): number | undefined {
  return (err as { api_error?: { err_code?: number } })?.api_error?.err_code;
}

/**
 * Event store on top of a JetStream stream.
 * Each appointment has its own subject, so its events can be replayed on their own,
 * and the subject sequence works as the aggregate version for optimistic concurrency.
 */
export class EventStore {
  constructor(private readonly nats: Nats) {}

  /** Loads all events of one appointment. `version` is the stream sequence of the last one (0 = new). */
  load(appointmentId: string): Promise<{ events: StoredEvent[]; version: number }> {
    return withSpan("eventStore.load", { "appointment.id": appointmentId }, async (span) => {
      const result = await this.loadInner(appointmentId);
      span.setAttribute("events.count", result.events.length);
      return result;
    });
  }

  private async loadInner(appointmentId: string): Promise<{ events: StoredEvent[]; version: number }> {
    const subject = eventSubject(appointmentId);

    let lastSeq: number;
    try {
      lastSeq = (await this.nats.jsm.streams.getMessage(STREAM, { last_by_subj: subject })).seq;
    } catch (err) {
      if (apiErrCode(err) === 10037 || /no message found/i.test(String(err))) return { events: [], version: 0 };
      throw err;
    }

    // Ordered consumer = lightweight, ephemeral replay of exactly this subject.
    const consumer = await this.nats.js.consumers.get(STREAM, { filterSubjects: [subject] });
    const messages = await consumer.consume();
    const events: StoredEvent[] = [];
    for await (const m of messages) {
      events.push({ seq: m.seq, event: jc.decode(m.data) });
      if (m.seq >= lastSeq) break;
    }
    messages.stop();
    return { events, version: lastSeq };
  }

  /**
   * Appends events only if nobody else wrote to this appointment since we loaded it
   * (Nats-Expected-Last-Subject-Sequence). The event id is used as Nats-Msg-Id, so a
   * retried publish inside the duplicate window is stored only once.
   */
  async append(appointmentId: string, events: AppointmentEvent[], expectedVersion: number): Promise<number> {
    let version = expectedVersion;
    for (const event of events) {
      version = await withSpan(
        "publish appointments.events",
        {
          "messaging.system": "nats",
          "messaging.destination": eventSubject(appointmentId),
          "event.type": event.type,
          "expected.version": version,
        },
        async (span) => {
          try {
            const ack = await this.nats.js.publish(eventSubject(appointmentId), jc.encode(event), {
              msgID: event.eventId,
              expect: { lastSubjectSequence: version },
              headers: traceHeaders(), // carries the trace to the projector
            });
            span.setAttribute("stream.seq", ack.seq);
            return ack.seq;
          } catch (err) {
            if (apiErrCode(err) === 10071 || /wrong last sequence/i.test(String(err))) {
              throw new ConcurrencyError("Appointment was changed by someone else, please retry");
            }
            throw err;
          }
        },
        { kind: SpanKind.PRODUCER },
      );
    }
    return version;
  }
}
