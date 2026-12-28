import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import os from "node:os";
import type { IngestEndpoint } from "@shared/types";
import { ingestSettings } from "../config";
import { streams } from "../storage/store";
import { ingestRecords } from "../streams/append";
import { parsePayload, type StreamRecord } from "../streams/payload";
import { toListener } from "./node-adapter";
import { json, messageOf } from "./respond";
import { createRouter } from "./router";

// The only network port Plumb opens, and only while an HTTP stream exists. Data pipelines
// push records here, each with its stream's token. Nothing else is served on it.

const MAX_BYTES = 50 * 1024 * 1024;
const MAX_RECORDS = 100_000;
const UNAUTHORIZED = "Missing or invalid stream token.";

class TooLarge extends Error {}

function presentedToken(request: Request): string | null {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  // Webhook senders like dbt Cloud can't set headers, so the URL form is accepted too.
  return bearer ?? request.headers.get("x-plumb-token") ?? new URL(request.url).searchParams.get("token");
}

function tokenMatches(token: string | null, expectedHash: string): boolean {
  if (!token) return false;
  return timingSafeEqual(createHash("sha256").update(token).digest(), Buffer.from(expectedHash, "hex"));
}

/** Counts bytes as they arrive, because a chunked request doesn't say its size up front. */
async function readBody(request: Request): Promise<string> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of request.body ?? []) {
    total += chunk.byteLength;
    if (total > MAX_BYTES) throw new TooLarge();
    chunks.push(chunk);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

export const handleIngest = createRouter({
  "POST /ingest/:id": async (request, { id }) => {
    const stream = await streams.get(id).catch(() => null);
    // The same answer for an unknown stream and a bad token, so ids can't be probed.
    if (!stream || !tokenMatches(presentedToken(request), stream.tokenHash)) return json({ error: UNAUTHORIZED }, 401);
    if (stream.status === "paused") return json({ error: "This stream is paused." }, 503, { "Retry-After": "30" });

    let records: StreamRecord[];
    try {
      records = parsePayload(request.headers.get("content-type") ?? "", await readBody(request));
    } catch (error) {
      if (error instanceof TooLarge) return json({ error: "The body is over the 50 MB limit." }, 413);
      return json({ error: messageOf(error) }, 400);
    }
    if (records.length === 0) return json({ error: "The body had no records." }, 400);
    if (records.length > MAX_RECORDS) return json({ error: `Send at most ${MAX_RECORDS} records per request.` }, 413);

    // The reply comes only after the write, so a sender that sees an error can safely retry.
    try {
      return json(await ingestRecords(id, records));
    } catch (error) {
      return json({ error: messageOf(error) }, 500);
    }
  },
});

let running: { server: http.Server; port: number; lan: boolean } | null = null;
let lastError: string | null = null;
let queue: Promise<void> = Promise.resolve();

async function close(): Promise<void> {
  if (!running) return;
  const { server } = running;
  running = null;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function sync(): Promise<void> {
  const wanted = (await streams.list()).some((s) => s.kind === "http");
  const { port, lan } = ingestSettings();
  if (running && wanted && running.port === port && running.lan === lan) return;
  await close();
  lastError = null;
  if (!wanted) return;
  const server = http.createServer(toListener(handleIngest));
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, lan ? "0.0.0.0" : "127.0.0.1", resolve);
    });
    server.on("error", (error) => (lastError = error.message));
    running = { server, port, lan };
  } catch (error) {
    lastError = (error as NodeJS.ErrnoException).code === "EADDRINUSE" ? `Port ${port} is already used by another program. Choose a different one in Settings.` : messageOf(error);
  }
}

/** Opens, moves or closes the port to match the streams and settings. One change at a time. */
export function syncIngestServer(): Promise<void> {
  queue = queue.then(sync, sync);
  return queue;
}

export function stopIngestServer(): Promise<void> {
  queue = queue.then(close, close);
  return queue;
}

function lanAddress(): string | null {
  for (const addresses of Object.values(os.networkInterfaces())) {
    const found = addresses?.find((a) => a.family === "IPv4" && !a.internal);
    if (found) return found.address;
  }
  return null;
}

export function ingestEndpoint(): IngestEndpoint {
  const { port, lan } = ingestSettings();
  const host = (lan && lanAddress()) || "127.0.0.1";
  return { url: `http://${host}:${port}/ingest`, listening: running !== null, error: lastError };
}
