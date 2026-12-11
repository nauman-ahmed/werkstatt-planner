<script setup lang="ts">
import type { AppointmentStatus } from "../api/graphql";
import { useAppointmentStore } from "../stores/appointments";

const store = useAppointmentStore();

const filters: (AppointmentStatus | "ALL")[] = ["ALL", "BOOKED", "CONFIRMED", "COMPLETED", "CANCELLED"];

const serviceLabel = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace("_", " ");
const formatSlot = (slot: string) =>
  new Date(slot).toLocaleString("de-DE", { weekday: "short", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

async function cancel(id: string) {
  const reason = window.prompt("Reason for cancelling?", "Customer called") ?? "";
  await store.cancel(id, reason).catch(() => undefined);
}
</script>

<template>
  <section class="card">
    <div class="list-head">
      <h2>Workshop schedule</h2>
      <div class="filters" role="tablist">
        <button
          v-for="f in filters"
          :key="f"
          :class="{ active: store.statusFilter === f }"
          @click="store.statusFilter = f"
        >
          {{ f === "ALL" ? "All" : serviceLabel(f) }}
          <span v-if="f !== 'ALL'" class="count">{{ store.counts[f] }}</span>
        </button>
      </div>
    </div>

    <p v-if="!store.appointments.length" class="empty">No appointments yet. Book one on the left.</p>

    <table v-else>
      <thead>
        <tr>
          <th>Slot</th>
          <th>Bay</th>
          <th>Vehicle</th>
          <th>Service</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="a in store.appointments"
          :key="a.id"
          :class="{ selected: store.selectedId === a.id, pending: store.pending.has(a.id) }"
        >
          <td>{{ formatSlot(a.slot) }}</td>
          <td>{{ a.bay }}</td>
          <td>
            <strong class="plate">{{ a.licensePlate }}</strong>
            <div class="muted">{{ a.customerName }}</div>
          </td>
          <td>{{ serviceLabel(a.service) }}</td>
          <td>
            <span class="badge" :class="a.status.toLowerCase()">{{ a.status }}</span>
            <span v-if="store.pending.has(a.id)" class="muted"> updating…</span>
          </td>
          <td class="actions">
            <button v-if="a.status === 'BOOKED'" @click="store.confirm(a.id)">Confirm</button>
            <button v-if="a.status === 'CONFIRMED'" @click="store.complete(a.id)">Complete</button>
            <button v-if="a.status === 'BOOKED' || a.status === 'CONFIRMED'" class="danger" @click="cancel(a.id)">
              Cancel
            </button>
            <button class="ghost" @click="store.loadHistory(a.id)">Events</button>
          </td>
        </tr>
      </tbody>
    </table>
  </section>
</template>
