import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { api, type Appointment, type AppointmentStatus, type BookInput, type StoredEvent } from "../api/graphql";

/**
 * Pinia store (setup syntax). Commands go to the API; the list is updated
 * from the live subscription once the projector has applied the events.
 * `pending` holds ids whose command was accepted but whose read model has not caught up yet.
 */
export const useAppointmentStore = defineStore("appointments", () => {
  const byId = ref<Record<string, Appointment>>({});
  const pending = ref<Set<string>>(new Set());
  const live = ref(false);
  const error = ref<string | null>(null);
  const statusFilter = ref<AppointmentStatus | "ALL">("ALL");
  const selectedId = ref<string | null>(null);
  const history = ref<StoredEvent[]>([]);

  const appointments = computed(() =>
    Object.values(byId.value)
      .filter((a) => statusFilter.value === "ALL" || a.status === statusFilter.value)
      .sort((a, b) => a.slot.localeCompare(b.slot) || a.bay - b.bay),
  );

  const counts = computed(() => {
    const c: Record<string, number> = { BOOKED: 0, CONFIRMED: 0, COMPLETED: 0, CANCELLED: 0 };
    for (const a of Object.values(byId.value)) c[a.status]++;
    return c;
  });

  function upsert(a: Appointment) {
    const current = byId.value[a.id];
    if (!current || a.version >= current.version) byId.value[a.id] = a; // ignore stale/out-of-order updates
    pending.value.delete(a.id);
    if (selectedId.value === a.id) void loadHistory(a.id);
  }

  async function load() {
    for (const a of await api.appointments()) upsert(a);
  }

  let unsubscribe: (() => void) | null = null;
  function connectLive() {
    unsubscribe?.();
    unsubscribe = api.onAppointmentUpdated(upsert, (isLive) => {
      live.value = isLive;
      if (isLive) void load(); // catch up on anything missed while disconnected
    });
  }

  async function runCommand(id: string, fn: () => Promise<unknown>) {
    error.value = null;
    pending.value.add(id);
    try {
      await fn();
    } catch (e) {
      pending.value.delete(id);
      error.value = (e as Error).message;
      throw e;
    }
  }

  async function book(input: BookInput) {
    error.value = null;
    try {
      const id = await api.book(input);
      if (!byId.value[id]) pending.value.add(id);
      return id;
    } catch (e) {
      error.value = (e as Error).message;
      throw e;
    }
  }

  const confirm = (id: string) => runCommand(id, () => api.confirm(id));
  const complete = (id: string) => runCommand(id, () => api.complete(id));
  const cancel = (id: string, reason: string) => runCommand(id, () => api.cancel(id, reason));

  async function loadHistory(id: string) {
    selectedId.value = id;
    history.value = await api.history(id);
  }

  return {
    appointments,
    counts,
    pending,
    live,
    error,
    statusFilter,
    selectedId,
    history,
    load,
    connectLive,
    book,
    confirm,
    complete,
    cancel,
    loadHistory,
  };
});
