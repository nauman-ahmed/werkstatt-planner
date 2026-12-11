<script setup lang="ts">
import { useAppointmentStore } from "../stores/appointments";

const store = useAppointmentStore();

function details(payload: string) {
  const { eventId: _e, appointmentId: _a, occurredAt: _o, type: _t, ...rest } = JSON.parse(payload);
  return Object.keys(rest).length ? JSON.stringify(rest) : "";
}
</script>

<template>
  <section class="card">
    <h2>Event history</h2>
    <p class="muted small">
      The source of truth. The table is only a projection of these events.
    </p>
    <p v-if="!store.selectedId" class="empty">Click "Events" on an appointment.</p>
    <ol v-else class="timeline">
      <li v-for="e in store.history" :key="e.seq">
        <div class="ev-head">
          <span class="ev-type">{{ e.type }}</span>
          <span class="muted">#{{ e.seq }} · {{ new Date(e.occurredAt).toLocaleTimeString("de-DE") }}</span>
        </div>
        <code v-if="details(e.payload)">{{ details(e.payload) }}</code>
      </li>
    </ol>
  </section>
</template>
