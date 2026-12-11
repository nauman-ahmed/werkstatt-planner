import { GraphQLError } from "graphql";
import { createSchema, Repeater } from "graphql-yoga";
import { StringCodec } from "nats";
import { DomainError, type AppointmentCommand, type ServiceType } from "../domain/appointment.js";
import type { AppointmentView } from "../domain/readModel.js";
import { ConcurrencyError, type EventStore } from "../infra/eventStore.js";
import { PROJECTED_SUBJECT_PREFIX, type Nats } from "../infra/nats.js";
import { SpanKind, withSpan } from "../infra/tracing.js";
import { handleCommand } from "./commandHandler.js";

const sc = StringCodec();

export interface Context {
  nats: Nats;
  store: EventStore;
}

const typeDefs = /* GraphQL */ `
  enum AppointmentStatus {
    BOOKED
    CONFIRMED
    COMPLETED
    CANCELLED
  }
  enum ServiceType {
    INSPECTION
    OIL_CHANGE
    TIRE_CHANGE
    BRAKE_SERVICE
    REPAIR
  }

  "Read model, built asynchronously by the projector from the event stream"
  type Appointment {
    id: ID!
    customerName: String!
    licensePlate: String!
    service: ServiceType!
    slot: String!
    bay: Int!
    status: AppointmentStatus!
    version: Int!
    updatedAt: String!
  }

  "One stored event: the source of truth (Event Sourcing)"
  type AppointmentEvent {
    seq: Int!
    type: String!
    occurredAt: String!
    payload: String!
  }

  "Commands only confirm that events were stored; the read model follows shortly after"
  type CommandResult {
    appointmentId: ID!
    version: Int!
  }

  input BookAppointmentInput {
    customerName: String!
    licensePlate: String!
    service: ServiceType!
    slot: String!
    bay: Int!
  }

  type Query {
    appointments: [Appointment!]!
    appointment(id: ID!): Appointment
    history(id: ID!): [AppointmentEvent!]!
  }

  type Mutation {
    bookAppointment(input: BookAppointmentInput!): CommandResult!
    confirmAppointment(id: ID!): CommandResult!
    completeAppointment(id: ID!): CommandResult!
    cancelAppointment(id: ID!, reason: String): CommandResult!
  }

  type Subscription {
    "Fires after the projector has updated the read model"
    appointmentUpdated: Appointment!
  }
`;

async function run(ctx: Context, command: AppointmentCommand) {
  try {
    return await handleCommand(command, ctx.store, ctx.nats.slots);
  } catch (err) {
    if (err instanceof DomainError) throw new GraphQLError(err.message, { extensions: { code: err.code } });
    if (err instanceof ConcurrencyError) throw new GraphQLError(err.message, { extensions: { code: "CONFLICT" } });
    throw err; // masked by Yoga as "Unexpected error"
  }
}

export const schema = createSchema<Context>({
  typeDefs,
  resolvers: {
    Query: {
      appointments: (_p, _a, { nats }) =>
        withSpan(
          "query appointments",
          {},
          async (span) => {
            // Collect keys first: awaiting other KV calls inside the keys() iterator ends it early.
            const keys: string[] = [];
            for await (const key of await nats.views.keys()) keys.push(key);
            const entries = await Promise.all(keys.map((k) => nats.views.get(k)));
            const result = entries.filter((e) => e?.operation === "PUT").map((e) => e!.json<AppointmentView>());
            span.setAttribute("appointments.count", result.length);
            return result.sort((a, b) => a.slot.localeCompare(b.slot) || a.bay - b.bay);
          },
          { kind: SpanKind.SERVER },
        ),
      appointment: async (_p, { id }: { id: string }, { nats }) => {
        const entry = await nats.views.get(id);
        return entry && entry.operation === "PUT" ? entry.json<AppointmentView>() : null;
      },
      history: (_p, { id }: { id: string }, { store }) =>
        withSpan(
          "query history",
          { "appointment.id": id },
          async () => {
            const { events } = await store.load(id);
            return events.map(({ seq, event }) => ({
              seq,
              type: event.type,
              occurredAt: event.occurredAt,
              payload: JSON.stringify(event),
            }));
          },
          { kind: SpanKind.SERVER },
        ),
    },
    Mutation: {
      bookAppointment: (
        _p,
        {
          input,
        }: { input: { customerName: string; licensePlate: string; service: ServiceType; slot: string; bay: number } },
        ctx,
      ) => run(ctx, { type: "BookAppointment", appointmentId: crypto.randomUUID(), ...input }),
      confirmAppointment: (_p, { id }: { id: string }, ctx) =>
        run(ctx, { type: "ConfirmAppointment", appointmentId: id }),
      completeAppointment: (_p, { id }: { id: string }, ctx) =>
        run(ctx, { type: "CompleteAppointment", appointmentId: id }),
      cancelAppointment: (_p, { id, reason }: { id: string; reason?: string }, ctx) =>
        run(ctx, { type: "CancelAppointment", appointmentId: id, reason: reason ?? "" }),
    },
    Subscription: {
      appointmentUpdated: {
        // Bridge core NATS -> GraphQL subscription (served to the browser as Server-Sent Events).
        subscribe: (_p, _a, { nats }) =>
          new Repeater<AppointmentView>(async (push, stop) => {
            const sub = nats.nc.subscribe(`${PROJECTED_SUBJECT_PREFIX}.>`);
            (async () => {
              for await (const m of sub) await push(JSON.parse(sc.decode(m.data)));
            })();
            await stop;
            sub.unsubscribe();
          }),
        resolve: (view: AppointmentView) => view,
      },
    },
  },
});
