import {
  connect,
  nanos,
  RetentionPolicy,
  StorageType,
  type JetStreamClient,
  type JetStreamManager,
  type KV,
  type NatsConnection,
} from "nats";
import { logger } from "./logger.js";

export const STREAM = "APPOINTMENTS";
export const EVENT_SUBJECT_PREFIX = "appointments.events";
/** Core NATS (not persisted) notification sent after the read model changed. */
export const PROJECTED_SUBJECT_PREFIX = "appointments.projected";
export const SLOTS_BUCKET = "slots";
export const VIEW_BUCKET = "appointments_view";

export interface Nats {
  nc: NatsConnection;
  js: JetStreamClient;
  jsm: JetStreamManager;
  slots: KV;
  views: KV;
}

/** Connects with retries (NATS may still be starting in Docker) and makes sure stream + buckets exist. */
export async function connectNats(): Promise<Nats> {
  const servers = process.env.NATS_URL ?? "nats://localhost:4222";
  const nc = await connect({
    servers,
    name: process.env.SERVICE_NAME,
    maxReconnectAttempts: -1,
    waitOnFirstConnect: true,
  });
  logger.info({ servers }, "connected to NATS");

  const jsm = await nc.jetstreamManager();
  try {
    await jsm.streams.info(STREAM);
  } catch {
    await jsm.streams.add({
      name: STREAM,
      // One subject per aggregate: appointments.events.<appointmentId>
      subjects: [`${EVENT_SUBJECT_PREFIX}.>`],
      retention: RetentionPolicy.Limits, // the stream IS the event log, keep everything
      storage: StorageType.File,
      duplicate_window: nanos(2 * 60 * 1000), // dedupe by Nats-Msg-Id for 2 minutes
    });
    logger.info({ stream: STREAM }, "created stream");
  }

  const js = nc.jetstream();
  const slots = await js.views.kv(SLOTS_BUCKET);
  const views = await js.views.kv(VIEW_BUCKET);
  return { nc, js, jsm, slots, views };
}

export function eventSubject(appointmentId: string) {
  return `${EVENT_SUBJECT_PREFIX}.${appointmentId}`;
}
