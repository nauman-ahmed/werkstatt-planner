import { describe, expect, it } from "vitest";
import { decide, DomainError, replay, slotKey, type AppointmentCommand } from "./appointment.js";

let n = 0;
const meta = () => ({ eventId: `e${++n}`, occurredAt: "2026-12-01T08:00:00.000Z" });

const book: AppointmentCommand = {
  type: "BookAppointment",
  appointmentId: "a1",
  customerName: "Anna Schmidt",
  licensePlate: "mi-ab 123",
  service: "INSPECTION",
  slot: "2026-12-02T09:00",
  bay: 1,
};

describe("appointment aggregate", () => {
  it("books a new appointment and normalises the plate", () => {
    const events = decide(book, replay([]), meta);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "AppointmentBooked", licensePlate: "MI-AB 123" });
  });

  it("rebuilds state by replaying events", () => {
    const booked = decide(book, replay([]), meta);
    const confirmed = decide({ type: "ConfirmAppointment", appointmentId: "a1" }, replay(booked), meta);
    const state = replay([...booked, ...confirmed]);
    expect(state).toMatchObject({ exists: true, status: "CONFIRMED" });
  });

  it("rejects completing an appointment that was never confirmed", () => {
    const booked = decide(book, replay([]), meta);
    expect(() => decide({ type: "CompleteAppointment", appointmentId: "a1" }, replay(booked), meta)).toThrow(
      DomainError,
    );
  });

  it("rejects cancelling twice", () => {
    const booked = decide(book, replay([]), meta);
    const cancelled = decide({ type: "CancelAppointment", appointmentId: "a1", reason: "" }, replay(booked), meta);
    expect(() =>
      decide({ type: "CancelAppointment", appointmentId: "a1", reason: "" }, replay([...booked, ...cancelled]), meta),
    ).toThrow(/CANCELLED/);
  });

  it("rejects invalid input", () => {
    expect(() => decide({ ...book, licensePlate: "nope" }, replay([]), meta)).toThrow(/License plate/);
    expect(() => decide({ ...book, bay: 9 }, replay([]), meta)).toThrow(/Bay/);
  });

  it("builds KV-safe slot keys", () => {
    expect(slotKey("2026-12-02T09:00", 2)).toBe("bay2.2026-12-02T09-00");
  });
});
