import { randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SECRET_HEADER } from "@shared/engine-protocol";
import { startPrivateServer } from "@engine/http/private-server";
import { json, ndjson } from "@engine/http/respond";
import { createRouter } from "@engine/http/router";

describe("router", () => {
  const route = createRouter({
    "GET /api/things/:id": (_request, { id }) => json({ id }),
    "GET /api/things/latest": () => json({ latest: true }),
    "POST /api/things": async (request) => json(await request.json()),
    "GET /api/broken": () => {
      throw new Error("It broke.");
    },
  });
  const call = async (method: string, url: string, body?: string) => {
    const response = await route(new Request(`http://engine.local${url}`, { method, body }));
    return [response.status, await response.json()];
  };

  it("passes decoded parameters", async () => expect(await call("GET", "/api/things/a%20b")).toEqual([200, { id: "a b" }]));
  it("prefers a fixed path over a parameter", async () => expect(await call("GET", "/api/things/latest")).toEqual([200, { latest: true }]));
  it("separates a missing path from a wrong method", async () => {
    expect((await call("GET", "/api/nothing"))[0]).toBe(404);
    expect((await call("DELETE", "/api/things/1"))[0]).toBe(405);
  });
  it("refuses malformed encoding instead of crashing", async () => expect((await call("GET", "/api/things/%E0%A4%A"))[0]).toBe(404));
  it("turns an error into a readable answer", async () => expect(await call("GET", "/api/broken")).toEqual([400, { error: "It broke." }]));
});

describe("private server", () => {
  const name = `plumb-test-${randomBytes(6).toString("hex")}`;
  const pipe = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : path.join(os.tmpdir(), `${name}.sock`);
  let server: http.Server;
  let aborted: Promise<void>;
  let markAborted: () => void;

  beforeAll(async () => {
    aborted = new Promise((resolve) => (markAborted = resolve));
    server = await startPrivateServer(
      pipe,
      "right",
      createRouter({
        "POST /api/echo": async (request) => json({ got: await request.text() }),
        "GET /api/endless": (request) =>
          ndjson(request, async (emit, signal) => {
            emit({ n: 1 });
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
            markAborted();
          }),
      }),
    );
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  const send = (route: string, secret: string | null, body?: string) =>
    new Promise<{ status: number; text: string }>((resolve, reject) => {
      const request = http.request({ socketPath: pipe, path: route, method: body === undefined ? "GET" : "POST", headers: secret === null ? {} : { [SECRET_HEADER]: secret } }, (response) => {
        let text = "";
        response.on("data", (chunk) => (text += chunk));
        response.on("end", () => resolve({ status: response.statusCode!, text }));
      });
      request.on("error", reject);
      request.end(body);
    });

  it("answers a request with this launch's secret", async () => expect(await send("/api/echo", "right", "hello")).toEqual({ status: 200, text: '{"got":"hello"}' }));
  it.each([null, "", "wrong"])("refuses the secret %j", async (secret) => expect((await send("/api/echo", secret, "hello")).status).toBe(403));

  it("stops the work when the caller goes away", async () => {
    const request = http.request({ socketPath: pipe, path: "/api/endless", headers: { [SECRET_HEADER]: "right" } }, (response) => response.once("data", () => request.destroy()));
    request.on("error", () => {});
    request.end();
    await aborted;
  });
});
