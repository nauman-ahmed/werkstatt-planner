# Werkstatt Planner: event-driven workshop appointments

A small SaaS-style app for booking car workshop appointments, built to practise the stack in the
betzemeier job ad: **Vue 3 + TypeScript**, **Node.js/TypeScript**, **GraphQL**, **NATS JetStream**,
**Event Sourcing + CQRS**, **Docker**, **Prometheus, Grafana, Loki + Tempo**, and **GitLab CI**.

## About this project

I built this as a learning project while preparing for a Fullstack Developer interview. The job ad
listed technologies I hadn't used in a job yet (Vue 3, NATS, Event Sourcing/CQRS, Grafana with Loki
and Tempo), so I built something real with them instead of only reading about them.

I built it quickly with an AI coding assistant, the same way I work day to day, and then went through
every part so I can explain and change it myself. It's a learning project, not a production system:
see "Possible next steps" at the end for what it would still need.

## Demo

[![Werkstatt Planner demo: booking an appointment](demo/werkstatt-planner-preview.gif)](demo/werkstatt-planner-demo.mp4)

**[Download the full demo video (MP4, 1:55, 2 MB)](https://github.com/nauman-ahmed/werkstatt-planner/raw/main/demo/werkstatt-planner-demo.mp4)**. It shows:
- Booking an appointment with live updates
- A double booking being rejected
- An appointment's life cycle and its event history
- The Grafana dashboard
- One booking as a distributed trace across the API, NATS and the projector

## Run it

```bash
docker compose up -d --build
```

| What | URL |
|---|---|
| Web app (Vue) | http://localhost:8088 |
| GraphQL API + GraphiQL | http://localhost:4000/graphql |
| Grafana dashboard | http://localhost:3000 (no login) |
| Prometheus | http://localhost:9090 |
| Loki (logs API) | http://localhost:3100 |
| Tempo (traces API) | http://localhost:3200 |
| Alloy (log collector UI) | http://localhost:12345 |
| NATS monitoring | http://localhost:8222 |

Rebuild the read model from the event log (replays every event):

```bash
REBUILD=true docker compose up -d projector
```

Then start it normally again with `docker compose up -d projector`.

Stop everything with `docker compose down`. Add `-v` to also delete the stored events.

Local development without Docker for the services (NATS still in Docker):

```bash
docker compose up -d nats
cd backend && npm install && npm run dev:api        # terminal 1
cd backend && npm run dev:projector                 # terminal 2
cd web && npm install && npm run dev                # terminal 3 -> http://localhost:5173
```

Tests: `cd backend && npm test` (unit tests for the aggregate's business rules).

## Architecture

```
 Vue 3 SPA ──GraphQL (POST)──▶ API service ──publish event──▶ NATS JetStream stream "APPOINTMENTS"
     ▲        mutations          (write side)                (the event log = source of truth)
     │                              │  ▲                               │
     │                              │  └─ replay events per            │ durable consumer
     │                              │     appointment (load state)     ▼   (at-least-once)
     │                              │                          Projector service (read side)
     │                              ▼                                  │ idempotent update
     │                      KV "slots" (bay+time lock)                 ▼
     │                                                         KV "appointments_view" (read model)
     │                                                                 │
     └──── GraphQL subscription (SSE) ◀── API ◀── core NATS "appointments.projected.<id>"
```

### Write side (commands)
1. A mutation such as `bookAppointment` becomes a **command**.
2. The API **loads all events** of that appointment (subject `appointments.events.<id>`) and
   **replays** them into the current state (`evolve`).
3. `decide(command, state)` checks the business rules and returns **new events**. Examples of rules:
   you can't complete an appointment that isn't confirmed, and the plate must be valid.
4. Events are appended with **optimistic concurrency**
   (`Nats-Expected-Last-Subject-Sequence`). If someone else changed the appointment in the meantime,
   the write is rejected with `CONFLICT`. Each event id is also the `Nats-Msg-Id`, so a retried
   publish isn't stored twice.
5. "One booking per bay and time slot" spans several appointments. It's enforced with an atomic
   `kv.create()` in the `slots` bucket. If storing the event fails, the reservation is undone.

### Read side (queries)
- The **projector** reads every event through a durable consumer and updates a flat view per
  appointment in the KV bucket `appointments_view`.
- Delivery is **at-least-once**, so the projection is **idempotent**. Each view stores the stream
  sequence it last applied, and older or duplicate events are skipped.
- After each update, it publishes a notification. The API forwards this to the browser as a GraphQL
  subscription over Server-Sent Events, so the UI updates live. This is **eventual consistency** in
  practice: the mutation returns first, and the table catches up a few milliseconds later.
- The read model can be **thrown away and rebuilt** from the event log at any time (`REBUILD=true`).

### Observability (metrics, logs and traces in Grafana)

```
 api, projector ──/metrics──────────────▶ Prometheus ◀── NATS exporter
       │        ──stdout JSON logs──▶ Alloy ──▶ Loki          ▲
       └────────OTLP traces─────────────────▶ Tempo ──span metrics / service graph
                                                   (remote write)
                         all three ──▶ Grafana (dashboard + Explore)
```

- **Metrics (Prometheus):** commands by result, command latency, events projected, duplicates
  skipped, **projection lag**. The NATS exporter adds stream size and **consumer pending**.
- **Logs (Loki):** both services log structured JSON (pino). **Grafana Alloy** reads container
  stdout through the Docker socket and pushes it to Loki with `service` and `level` labels.
- **Traces (Tempo):** OpenTelemetry spans for every command (`eventStore.load`, `decide`,
  `kv.reserveSlot`, `publish`). The **trace context travels in the NATS message headers**
  (`traceparent`), so the projector continues the same trace. One trace shows the full path:
  GraphQL command → event stored in JetStream → read model updated.
- **Correlation:** every log line written inside a span has `trace_id`/`span_id`.
  - In Grafana, a log line's **TraceID** link opens the trace.
  - In a trace, the **logs icon** opens the matching Loki lines.
  - Tempo's metrics generator builds a **service graph** (user → api → projector) in Prometheus.
- The pre-provisioned dashboard "Werkstatt – Event-Driven Overview" has metric panels, log rate,
  a recent traces table (click a trace ID) and a live log panel.

Useful queries in Grafana → Explore:
- Loki: `{service="api"} | json | level="warn"` shows rejected commands with their reason
- Tempo (TraceQL): `{ name = "project appointments.events" && duration > 5ms }` finds slow projections
- Tempo: `{ status = error }` finds failed commands such as slot conflicts

## Project layout

```
backend/
  src/domain/appointment.ts   aggregate: commands, events, decide/evolve (pure, unit tested)
  src/domain/readModel.ts     projection logic (idempotent)
  src/infra/eventStore.ts     JetStream event store: load (replay) + append (optimistic concurrency)
  src/infra/nats.ts           connection, stream and KV bucket setup
  src/infra/tracing.ts        OpenTelemetry setup, spans, trace context in NATS headers
  src/api/                    GraphQL Yoga server, schema, command handler
  src/projector/              read-side service
web/                          Vue 3 + TypeScript + Pinia SPA (served by nginx in Docker)
observability/                Prometheus, Loki/Alloy, Tempo configs; Grafana datasources + dashboard
                              (configs are copied into small images, so no bind mounts are needed)
.gitlab-ci.yml                test -> build -> push images
```

## Try in GraphiQL (http://localhost:4000/graphql)

```graphql
mutation {
  bookAppointment(input: {
    customerName: "Anna Schmidt", licensePlate: "MI-AB 123",
    service: INSPECTION, slot: "2026-12-02T09:00", bay: 1
  }) { appointmentId version }
}

query { appointments { id licensePlate status version } }

query { history(id: "<appointmentId>") { seq type occurredAt payload } }
```

## Possible next steps
- Kubernetes manifests / Helm chart and an ArgoCD Application (GitOps)
- PostgreSQL or MongoDB read model for richer queries
- Authentication with roles (service advisor vs. mechanic)
- Snapshots for long-lived aggregates; event versioning (upcasters)
- AI feature: suggest the job duration or a free slot from the description of the problem
