import type { FromEngine, ToEngine } from "@shared/engine-protocol";
import type http from "node:http";
import { startAlertScheduler } from "./alerts/runner";
import { applySettings } from "./config";
import { stopIngestServer, syncIngestServer } from "./http/ingest-server";
import { startPrivateServer } from "./http/private-server";
import { createRouter } from "./http/router";
import { handleApi } from "./routes";
import { internalRoutes } from "./routes/internal";
import { closeDb, dbReady } from "./storage/db";
import { subscribeProgress, subscribeUpdates } from "./streams/bus";
import { resumeStreams, stopAllKafka } from "./streams/kafka";

// The engine runs in its own process, so a heavy import or query never freezes the
// window, and a crash here can be recovered without losing the app.

const port = process.parentPort;
const send = (message: FromEngine) => port.postMessage(message);
let server: http.Server | null = null;

const handleInternal = createRouter(internalRoutes);
const handle = (request: Request) => (new URL(request.url).pathname.startsWith("/internal/") ? handleInternal(request) : handleApi(request));

async function start(message: Extract<ToEngine, { type: "start" }>): Promise<void> {
  applySettings(message.settings);
  await dbReady();
  server = await startPrivateServer(message.pipe, message.secret, handle);
  subscribeUpdates((update) => send({ type: "update", update }));
  subscribeProgress((progress) => send({ type: "import-progress", progress }));
  send({ type: "ready" });
  startAlertScheduler();
  await syncIngestServer();
  await resumeStreams();
}

async function shutdown(): Promise<void> {
  server?.closeAllConnections();
  await Promise.allSettled([stopIngestServer(), stopAllKafka()]);
  await closeDb();
  send({ type: "closed" });
  process.exit(0);
}

port.on("message", (event: { data: ToEngine }) => {
  const message = event.data;
  if (message.type === "start") {
    start(message).catch((error) => send({ type: "failed", message: error instanceof Error ? error.message : String(error) }));
  } else if (message.type === "settings") {
    applySettings(message.settings);
    void syncIngestServer();
  } else if (message.type === "shutdown") {
    shutdown().catch(() => process.exit(1));
  }
});

// Something unexpected in a background job, such as a Kafka client, shouldn't end the engine.
process.on("unhandledRejection", (reason) => console.error("Unhandled rejection:", reason instanceof Error ? reason.stack : reason));
