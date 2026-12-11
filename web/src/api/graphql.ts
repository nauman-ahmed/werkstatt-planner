/** Tiny GraphQL client: fetch for queries/mutations, Server-Sent Events for subscriptions. */

export type ServiceType = "INSPECTION" | "OIL_CHANGE" | "TIRE_CHANGE" | "BRAKE_SERVICE" | "REPAIR";
export type AppointmentStatus = "BOOKED" | "CONFIRMED" | "COMPLETED" | "CANCELLED";

export interface Appointment {
  id: string;
  customerName: string;
  licensePlate: string;
  service: ServiceType;
  slot: string;
  bay: number;
  status: AppointmentStatus;
  version: number;
  updatedAt: string;
}

export interface StoredEvent {
  seq: number;
  type: string;
  occurredAt: string;
  payload: string;
}

export interface BookInput {
  customerName: string;
  licensePlate: string;
  service: ServiceType;
  slot: string;
  bay: number;
}

const ENDPOINT = "/graphql";
const FIELDS = "id customerName licensePlate service slot bay status version updatedAt";

export class GraphQLRequestError extends Error {
  constructor(
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

async function request<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (body.errors?.length) {
    const [err] = body.errors;
    throw new GraphQLRequestError(err.message, err.extensions?.code);
  }
  return body.data as T;
}

export const api = {
  appointments: () =>
    request<{ appointments: Appointment[] }>(`query { appointments { ${FIELDS} } }`).then((d) => d.appointments),

  history: (id: string) =>
    request<{ history: StoredEvent[] }>(`query($id: ID!) { history(id: $id) { seq type occurredAt payload } }`, {
      id,
    }).then((d) => d.history),

  book: (input: BookInput) =>
    request<{ bookAppointment: { appointmentId: string } }>(
      `mutation($input: BookAppointmentInput!) { bookAppointment(input: $input) { appointmentId version } }`,
      { input },
    ).then((d) => d.bookAppointment.appointmentId),

  confirm: (id: string) => request(`mutation($id: ID!) { confirmAppointment(id: $id) { version } }`, { id }),
  complete: (id: string) => request(`mutation($id: ID!) { completeAppointment(id: $id) { version } }`, { id }),
  cancel: (id: string, reason: string) =>
    request(`mutation($id: ID!, $reason: String) { cancelAppointment(id: $id, reason: $reason) { version } }`, {
      id,
      reason,
    }),

  /** GraphQL subscription over SSE (graphql-yoga). Returns an unsubscribe function. */
  onAppointmentUpdated(onData: (a: Appointment) => void, onStatus: (live: boolean) => void): () => void {
    const url = new URL(ENDPOINT, window.location.origin);
    url.searchParams.set("query", `subscription { appointmentUpdated { ${FIELDS} } }`);
    const source = new EventSource(url);
    const handle = (e: MessageEvent) => {
      const payload = JSON.parse(e.data);
      if (payload?.data?.appointmentUpdated) onData(payload.data.appointmentUpdated);
    };
    source.addEventListener("next", handle as EventListener);
    source.addEventListener("message", handle as EventListener);
    source.onopen = () => onStatus(true);
    source.onerror = () => onStatus(false); // EventSource reconnects on its own
    return () => source.close();
  },
};
