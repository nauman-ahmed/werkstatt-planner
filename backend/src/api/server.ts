import { createServer } from "node:http";
import { createYoga } from "graphql-yoga";
import { EventStore } from "../infra/eventStore.js";
import { logger } from "../infra/logger.js";
import { metricsHandler } from "../infra/metrics.js";
import { connectNats } from "../infra/nats.js";
import { schema, type Context } from "./schema.js";

const port = Number(process.env.PORT ?? 4000);

const nats = await connectNats();
const store = new EventStore(nats);

const yoga = createYoga<{}, Context>({
  schema,
  context: () => ({ nats, store }),
  graphqlEndpoint: "/graphql",
  logging: false,
});

const server = createServer((req, res) => {
  if (req.url === "/metrics") return void metricsHandler(req, res);
  if (req.url === "/health") return void res.end(nats.nc.isClosed() ? "nats down" : "ok");
  return yoga(req, res);
});

server.listen(port, () => logger.info({ port }, "GraphQL API ready at /graphql"));

async function shutdown() {
  logger.info("shutting down");
  server.close();
  await nats.nc.drain();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
