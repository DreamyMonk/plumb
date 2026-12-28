import { createHash } from "node:crypto";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applySettings } from "@engine/config";
import { ingestEndpoint, stopIngestServer, syncIngestServer } from "@engine/http/ingest-server";
import { closeDb } from "@engine/storage/db";
import { streams, type StoredStream } from "@engine/storage/store";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
const settings = (ingestPort: number) => ({ ai: { provider: "anthropic" as const, model: "", address: "", key: null }, kafkaUsername: null, kafkaPassword: null, ingestPort, ingestLan: false });
const stream: StoredStream = {
  id: "s1", name: "orders", kind: "http", target: "table", dedupeKey: "id", eventTable: null, table: null, status: "active",
  createdAt: new Date().toISOString(), rowsReceived: 0, rowsDuplicate: 0, rowsRejected: 0, cellsRejected: 0,
  tokenHash: createHash("sha256").update("token").digest("hex"),
};
const push = (url: string, body: BodyInit, headers: Record<string, string> = { Authorization: "Bearer token" }) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body, duplex: "half" } as RequestInit);

let port: number;
beforeAll(async () => {
  port = await freePort();
  applySettings(settings(port));
});
afterAll(async () => {
  await stopIngestServer();
  await closeDb();
});

describe("the stream port", () => {
  it("stays closed until an HTTP stream exists", async () => {
    await syncIngestServer();
    expect(ingestEndpoint().listening).toBe(false);
    await expect(push(`http://127.0.0.1:${port}/ingest/s1`, "[]")).rejects.toThrow();
  });

  it("accepts records with the stream's token and skips repeats", async () => {
    await streams.save(stream);
    await syncIngestServer();
    const { url } = ingestEndpoint();
    expect(await (await push(`${url}/s1`, '[{"id":1},{"id":2}]')).json()).toMatchObject({ accepted: 2 });
    expect(await (await push(`${url}/s1`, '[{"id":2},{"id":3}]')).json()).toMatchObject({ accepted: 1, duplicates: 1 });
  });

  it("answers the same for a bad token and an unknown stream", async () => {
    const { url } = ingestEndpoint();
    const [bad, unknown] = await Promise.all([push(`${url}/s1`, "[]", { Authorization: "Bearer nope" }), push(`${url}/other`, "[]")]);
    expect([bad.status, unknown.status]).toEqual([401, 401]);
    expect(await bad.text()).toBe(await unknown.text());
  });

  it("serves nothing else", async () => {
    for (const path of ["/", "/api/datasets", "/api/status", "/internal/check-key", "/internal/import-files"]) {
      expect((await fetch(`http://127.0.0.1:${port}${path}`)).status).toBe(404);
    }
  });

  it("stops a body over 50 MB even when its size isn't declared", async () => {
    const megabyte = new Uint8Array(1024 * 1024).fill(32);
    let sent = 0;
    const endless = new ReadableStream({
      pull(controller) {
        if (sent++ < 60) controller.enqueue(megabyte);
        else controller.close();
      },
    });
    const status = await push(`${ingestEndpoint().url}/s1`, endless).then((r) => r.status, () => "cut off");
    expect([413, "cut off"]).toContain(status);
    expect((await streams.get("s1"))!.rowsReceived).toBe(3);
  });

  it("says so when the port is taken, and recovers on another", async () => {
    const taken = await freePort();
    const blocker = net.createServer().listen(taken, "127.0.0.1");
    await new Promise((resolve) => blocker.once("listening", resolve));
    applySettings(settings(taken));
    await syncIngestServer();
    expect(ingestEndpoint()).toMatchObject({ listening: false, error: expect.stringContaining("already used") });
    blocker.close();
    applySettings(settings(port));
    await syncIngestServer();
    expect(ingestEndpoint()).toMatchObject({ listening: true, error: null });
  });

  it("closes again when the last HTTP stream is deleted", async () => {
    await streams.remove("s1");
    await syncIngestServer();
    expect(ingestEndpoint().listening).toBe(false);
  });
});
