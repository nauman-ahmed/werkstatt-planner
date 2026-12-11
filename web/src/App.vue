<script setup lang="ts">
import { onMounted } from "vue";
import AppointmentList from "./components/AppointmentList.vue";
import BookingForm from "./components/BookingForm.vue";
import EventHistory from "./components/EventHistory.vue";
import { useAppointmentStore } from "./stores/appointments";

const store = useAppointmentStore();

onMounted(() => {
  void store.load();
  store.connectLive();
});
</script>

<template>
  <header>
    <div>
      <h1>Werkstatt Planner</h1>
      <p class="muted">Workshop appointments · Vue 3 · GraphQL · NATS JetStream · Event Sourcing / CQRS</p>
    </div>
    <span class="live" :class="{ on: store.live }">{{ store.live ? "● Live" : "○ Reconnecting" }}</span>
  </header>

  <main>
    <div class="side">
      <BookingForm />
      <EventHistory />
    </div>
    <AppointmentList />
  </main>
</template>
