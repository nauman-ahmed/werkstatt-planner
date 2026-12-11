<script setup lang="ts">
import { reactive, ref } from "vue";
import type { ServiceType } from "../api/graphql";
import { useAppointmentStore } from "../stores/appointments";

const store = useAppointmentStore();

const services: { value: ServiceType; label: string }[] = [
  { value: "INSPECTION", label: "Inspection" },
  { value: "OIL_CHANGE", label: "Oil change" },
  { value: "TIRE_CHANGE", label: "Tire change" },
  { value: "BRAKE_SERVICE", label: "Brake service" },
  { value: "REPAIR", label: "Repair" },
];

function nextFullHour() {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setMinutes(0, 0, 0);
  d.setHours(9);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:00`;
}

const form = reactive({
  customerName: "",
  licensePlate: "",
  service: "INSPECTION" as ServiceType,
  slot: nextFullHour(),
  bay: 1,
});
const submitting = ref(false);
const lastBooked = ref<string | null>(null);

async function submit() {
  submitting.value = true;
  lastBooked.value = null;
  try {
    await store.book({ ...form });
    lastBooked.value = `${form.licensePlate.toUpperCase()} booked`;
    form.customerName = "";
    form.licensePlate = "";
  } catch {
    /* error is shown from the store */
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <form class="card" @submit.prevent="submit">
    <h2>New appointment</h2>

    <label>
      Customer
      <input v-model="form.customerName" placeholder="Anna Schmidt" required />
    </label>

    <label>
      License plate
      <input v-model="form.licensePlate" placeholder="MI-AB 123" required />
    </label>

    <label>
      Service
      <select v-model="form.service">
        <option v-for="s in services" :key="s.value" :value="s.value">{{ s.label }}</option>
      </select>
    </label>

    <div class="row">
      <label>
        Slot
        <input v-model="form.slot" type="datetime-local" step="1800" required />
      </label>
      <label>
        Bay
        <select v-model.number="form.bay">
          <option v-for="b in 3" :key="b" :value="b">Bay {{ b }}</option>
        </select>
      </label>
    </div>

    <button type="submit" class="primary" :disabled="submitting">
      {{ submitting ? "Booking…" : "Book appointment" }}
    </button>

    <p v-if="store.error" class="error" role="alert">{{ store.error }}</p>
    <p v-else-if="lastBooked" class="ok">{{ lastBooked }}. Command stored as an event.</p>
  </form>
</template>
