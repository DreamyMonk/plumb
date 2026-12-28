import type { StreamInfo } from "@shared/types";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { syncIngestServer } from "../http/ingest-server";
import { json, messageOf, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { newId, streams, type StoredStream } from "../storage/store";
import { startKafka, stopKafka } from "../streams/kafka";

const streamBody = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["http", "kafka"]),
  target: z.enum(["table", "events"]),
  dedupeKey: z.string().trim().min(1).nullish(),
  eventTable: z.string().nullish(),
  kafka: z
    .object({
      brokers: z.array(z.string().trim().min(1)).min(1),
      topic: z.string().trim().min(1),
      fromBeginning: z.boolean(),
      ssl: z.boolean(),
      saslMechanism: z.enum(["plain", "scram-sha-256", "scram-sha-512"]).optional(),
    })
    .optional(),
});

const publicView = ({ tokenHash: _hidden, ...info }: StoredStream): StreamInfo => info;

export const streamRoutes: Routes = {
  "GET /api/streams": async () => {
    const list = await streams.list();
    return json(list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicView));
  },

  "POST /api/streams": async (request) => {
    const input = streamBody.parse(await request.json());
    if (input.kind === "kafka" && !input.kafka) return json({ error: "Add your brokers and topic." }, 400);

    // The token is shown once. Only its hash is stored.
    const token = `plumb_${randomBytes(24).toString("base64url")}`;
    const stream: StoredStream = {
      id: newId(),
      name: input.name,
      kind: input.kind,
      target: input.target,
      dedupeKey: input.dedupeKey ?? null,
      eventTable: input.eventTable ?? null,
      table: null,
      status: "active",
      createdAt: new Date().toISOString(),
      rowsReceived: 0,
      rowsDuplicate: 0,
      rowsRejected: 0,
      cellsRejected: 0,
      kafka: input.kafka,
      tokenHash: createHash("sha256").update(token).digest("hex"),
    };
    await streams.save(stream);

    if (stream.kind === "http") {
      await syncIngestServer();
      return json({ stream: publicView(stream), token });
    }
    try {
      await startKafka(stream);
      return json({ stream: publicView(stream) });
    } catch (error) {
      const failed: StoredStream = { ...stream, status: "error", lastError: messageOf(error) };
      await streams.save(failed);
      return json({ stream: publicView(failed) });
    }
  },

  "PATCH /api/streams/:id": async (request, { id }) => {
    const { action } = z.object({ action: z.enum(["pause", "resume"]) }).parse(await request.json());
    const stream = await streams.get(id);
    if (!stream) return notFound("Stream");

    let next: StoredStream;
    if (action === "pause") {
      if (stream.kind === "kafka") await stopKafka(id);
      next = { ...stream, status: "paused" };
    } else {
      try {
        if (stream.kind === "kafka") await startKafka(stream);
        next = { ...stream, status: "active", lastError: undefined };
      } catch (error) {
        next = { ...stream, status: "error", lastError: messageOf(error) };
      }
    }
    await streams.save(next);
    return json(publicView(next));
  },

  // Deleting a stream keeps the table it filled.
  "DELETE /api/streams/:id": async (_request, { id }) => {
    await stopKafka(id);
    await streams.remove(id);
    await syncIngestServer();
    return json({ ok: true });
  },
};
