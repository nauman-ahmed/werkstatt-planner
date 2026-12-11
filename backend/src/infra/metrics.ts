import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import client from "prom-client";

export const registry = new client.Registry();
registry.setDefaultLabels({ service: process.env.SERVICE_NAME ?? "werkstatt" });
client.collectDefaultMetrics({ register: registry });

// ---- Write side (API) ----
export const commandsTotal = new client.Counter({
  name: "werkstatt_commands_total",
  help: "Commands handled, by command type and result",
  labelNames: ["command", "result"] as const,
  registers: [registry],
});

export const commandDuration = new client.Histogram({
  name: "werkstatt_command_duration_seconds",
  help: "Time to load the aggregate, decide and append events",
  labelNames: ["command"] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1],
  registers: [registry],
});

// ---- Read side (projector) ----
export const eventsProjected = new client.Counter({
  name: "werkstatt_events_projected_total",
  help: "Events applied to the read model, by event type",
  labelNames: ["type"] as const,
  registers: [registry],
});

export const eventsSkipped = new client.Counter({
  name: "werkstatt_events_skipped_total",
  help: "Duplicate or already-applied events skipped by the idempotent projector",
  registers: [registry],
});

export const projectionLag = new client.Histogram({
  name: "werkstatt_projection_lag_seconds",
  help: "Time from event creation to read model update (eventual consistency)",
  buckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5],
  registers: [registry],
});

export async function metricsHandler(_req: IncomingMessage, res: ServerResponse) {
  res.writeHead(200, { "Content-Type": registry.contentType });
  res.end(await registry.metrics());
}

/** Standalone /metrics server for services without their own HTTP server. */
export function startMetricsServer(port: number) {
  return createServer((req, res) => {
    if (req.url === "/metrics") return void metricsHandler(req, res);
    if (req.url === "/health") return void res.end("ok");
    res.writeHead(404).end();
  }).listen(port);
}
