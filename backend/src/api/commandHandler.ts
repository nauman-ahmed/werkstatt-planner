import { randomUUID } from "node:crypto";
import { StringCodec, type KV } from "nats";
import { decide, DomainError, replay, slotKey, type AppointmentCommand } from "../domain/appointment.js";
import { ConcurrencyError, type EventStore } from "../infra/eventStore.js";
import { logger } from "../infra/logger.js";
import { commandDuration, commandsTotal } from "../infra/metrics.js";
import { SpanKind, withSpan } from "../infra/tracing.js";

const sc = StringCodec();

/**
 * Write side of CQRS: load events -> rebuild state -> decide -> append new events.
 * The read model is NOT updated here; the projector does that asynchronously.
 */
export function handleCommand(
  command: AppointmentCommand,
  store: EventStore,
  slots: KV,
): Promise<{ appointmentId: string; version: number }> {
  return withSpan(
    `command ${command.type}`,
    { "command.type": command.type, "appointment.id": command.appointmentId },
    () => handle(command, store, slots),
    { kind: SpanKind.SERVER },
  );
}

async function handle(
  command: AppointmentCommand,
  store: EventStore,
  slots: KV,
): Promise<{ appointmentId: string; version: number }> {
  const stopTimer = commandDuration.startTimer({ command: command.type });
  const log = logger.child({ command: command.type, appointmentId: command.appointmentId });
  try {
    const { events, version } = await store.load(command.appointmentId);
    const state = replay(events.map((e) => e.event));
    const newEvents = await withSpan("decide", { "state.status": state.exists ? state.status : "NEW" }, async () =>
      decide(command, state, () => ({
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
      })),
    );

    // Cross-aggregate rule "one appointment per bay and slot": reserve the slot atomically.
    // kv.create() fails if the key already exists, so two parallel bookings cannot both win.
    let reservedKey: string | undefined;
    const booked = newEvents[0];
    if (booked?.type === "AppointmentBooked") {
      reservedKey = slotKey(booked.slot, booked.bay);
      try {
        const key = reservedKey;
        await withSpan("kv.reserveSlot", { "slot.key": key }, () =>
          slots.create(key, sc.encode(command.appointmentId)),
        );
      } catch {
        throw new DomainError(`Bay ${booked.bay} is already booked at ${booked.slot.replace("T", " ")}`, "SLOT_TAKEN");
      }
    }

    let newVersion: number;
    try {
      newVersion = await store.append(command.appointmentId, newEvents, version);
    } catch (err) {
      if (reservedKey) await slots.delete(reservedKey); // compensate
      throw err;
    }

    if (command.type === "CancelAppointment" && state.exists) {
      await slots.delete(slotKey(state.slot, state.bay)); // free the slot again
    }

    commandsTotal.inc({ command: command.type, result: "ok" });
    log.info({ version: newVersion, events: newEvents.map((e) => e.type) }, "command accepted");
    return { appointmentId: command.appointmentId, version: newVersion };
  } catch (err) {
    const result = err instanceof DomainError ? "rejected" : err instanceof ConcurrencyError ? "conflict" : "error";
    commandsTotal.inc({ command: command.type, result });
    if (result === "error") log.error({ err }, "command failed");
    else log.warn({ reason: (err as Error).message }, `command ${result}`);
    throw err;
  } finally {
    stopTimer();
  }
}
