/**
 * Appointment aggregate, written in the "decide / evolve" style:
 *   - evolve(state, event) -> state     rebuilds state by replaying events (Event Sourcing)
 *   - decide(command, state) -> events  validates a command against current state (write side of CQRS)
 * Both are pure functions, so they are easy to unit test.
 */

export const SERVICE_TYPES = ["INSPECTION", "OIL_CHANGE", "TIRE_CHANGE", "BRAKE_SERVICE", "REPAIR"] as const;
export type ServiceType = (typeof SERVICE_TYPES)[number];

export type AppointmentStatus = "BOOKED" | "CONFIRMED" | "COMPLETED" | "CANCELLED";

// ---------- Events (facts that happened, past tense) ----------

interface EventBase {
  eventId: string;
  appointmentId: string;
  occurredAt: string;
}

export type AppointmentEvent =
  | (EventBase & {
      type: "AppointmentBooked";
      customerName: string;
      licensePlate: string;
      service: ServiceType;
      slot: string; // ISO date-time, e.g. 2026-12-01T09:00
      bay: number;
    })
  | (EventBase & { type: "AppointmentConfirmed" })
  | (EventBase & { type: "AppointmentCompleted" })
  | (EventBase & { type: "AppointmentCancelled"; reason: string });

export type AppointmentEventType = AppointmentEvent["type"];

// ---------- Commands (intentions, imperative) ----------

export type AppointmentCommand =
  | {
      type: "BookAppointment";
      appointmentId: string;
      customerName: string;
      licensePlate: string;
      service: ServiceType;
      slot: string;
      bay: number;
    }
  | { type: "ConfirmAppointment"; appointmentId: string }
  | { type: "CompleteAppointment"; appointmentId: string }
  | { type: "CancelAppointment"; appointmentId: string; reason: string };

// ---------- State ----------

export type AppointmentState =
  | { exists: false }
  | {
      exists: true;
      id: string;
      customerName: string;
      licensePlate: string;
      service: ServiceType;
      slot: string;
      bay: number;
      status: AppointmentStatus;
    };

export const initialState: AppointmentState = { exists: false };

export class DomainError extends Error {
  constructor(
    message: string,
    public readonly code: string,
  ) {
    super(message);
  }
}

export const BAYS = 3;
const PLATE_RE = /^[A-ZÄÖÜ]{1,3}-[A-Z]{1,2} ?\d{1,4}[EH]?$/;

export function evolve(state: AppointmentState, event: AppointmentEvent): AppointmentState {
  switch (event.type) {
    case "AppointmentBooked":
      return {
        exists: true,
        id: event.appointmentId,
        customerName: event.customerName,
        licensePlate: event.licensePlate,
        service: event.service,
        slot: event.slot,
        bay: event.bay,
        status: "BOOKED",
      };
    case "AppointmentConfirmed":
      return state.exists ? { ...state, status: "CONFIRMED" } : state;
    case "AppointmentCompleted":
      return state.exists ? { ...state, status: "COMPLETED" } : state;
    case "AppointmentCancelled":
      return state.exists ? { ...state, status: "CANCELLED" } : state;
  }
}

export function replay(events: AppointmentEvent[]): AppointmentState {
  return events.reduce(evolve, initialState);
}

type NewEvent = { eventId: string; occurredAt: string };

export function decide(command: AppointmentCommand, state: AppointmentState, meta: () => NewEvent): AppointmentEvent[] {
  const base = (id: string) => ({ ...meta(), appointmentId: id });

  if (command.type === "BookAppointment") {
    if (state.exists) throw new DomainError("Appointment already exists", "ALREADY_EXISTS");
    const customerName = command.customerName.trim();
    const licensePlate = command.licensePlate.trim().toUpperCase();
    if (customerName.length < 2) throw new DomainError("Customer name is too short", "INVALID_INPUT");
    if (!PLATE_RE.test(licensePlate))
      throw new DomainError("License plate must look like 'MI-AB 123'", "INVALID_INPUT");
    if (!Number.isInteger(command.bay) || command.bay < 1 || command.bay > BAYS)
      throw new DomainError(`Bay must be between 1 and ${BAYS}`, "INVALID_INPUT");
    const slotDate = new Date(command.slot);
    if (Number.isNaN(slotDate.getTime())) throw new DomainError("Slot is not a valid date", "INVALID_INPUT");
    return [
      {
        ...base(command.appointmentId),
        type: "AppointmentBooked",
        customerName,
        licensePlate,
        service: command.service,
        slot: command.slot.slice(0, 16), // normalise to YYYY-MM-DDTHH:mm
        bay: command.bay,
      },
    ];
  }

  if (!state.exists) throw new DomainError("Appointment not found", "NOT_FOUND");

  switch (command.type) {
    case "ConfirmAppointment":
      if (state.status !== "BOOKED")
        throw new DomainError(`Cannot confirm an appointment that is ${state.status}`, "INVALID_STATE");
      return [{ ...base(state.id), type: "AppointmentConfirmed" }];
    case "CompleteAppointment":
      if (state.status !== "CONFIRMED")
        throw new DomainError("Only confirmed appointments can be completed", "INVALID_STATE");
      return [{ ...base(state.id), type: "AppointmentCompleted" }];
    case "CancelAppointment":
      if (state.status === "COMPLETED" || state.status === "CANCELLED")
        throw new DomainError(`Cannot cancel an appointment that is ${state.status}`, "INVALID_STATE");
      return [{ ...base(state.id), type: "AppointmentCancelled", reason: command.reason.trim() || "No reason" }];
  }
}

/** KV keys only allow [-/_=.a-zA-Z0-9], so ':' in the ISO time is replaced. */
export function slotKey(slot: string, bay: number): string {
  return `bay${bay}.${slot.replace(/:/g, "-")}`;
}
