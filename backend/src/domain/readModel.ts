import type { AppointmentEvent, AppointmentStatus, ServiceType } from "./appointment.js";

/** Read model (query side of CQRS): a flat, query-friendly view of one appointment. */
export interface AppointmentView {
  id: string;
  customerName: string;
  licensePlate: string;
  service: ServiceType;
  slot: string;
  bay: number;
  status: AppointmentStatus;
  /** Stream sequence of the last event applied. Used to make the projection idempotent. */
  version: number;
  updatedAt: string;
}

/**
 * Applies one event to the view. Returns null when the event was already applied
 * (duplicate or replayed delivery), so the projector can skip it safely.
 */
export function project(
  view: AppointmentView | undefined,
  event: AppointmentEvent,
  seq: number,
): AppointmentView | null {
  if (view && seq <= view.version) return null;

  if (event.type === "AppointmentBooked") {
    return {
      id: event.appointmentId,
      customerName: event.customerName,
      licensePlate: event.licensePlate,
      service: event.service,
      slot: event.slot,
      bay: event.bay,
      status: "BOOKED",
      version: seq,
      updatedAt: event.occurredAt,
    };
  }
  if (!view) return null; // status change for an unknown appointment: ignore

  const status: AppointmentStatus =
    event.type === "AppointmentConfirmed"
      ? "CONFIRMED"
      : event.type === "AppointmentCompleted"
        ? "COMPLETED"
        : "CANCELLED";
  return { ...view, status, version: seq, updatedAt: event.occurredAt };
}
