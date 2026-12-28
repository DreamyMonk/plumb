import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

function toRequest(req: IncomingMessage, signal: AbortSignal): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(new URL(req.url ?? "/", "http://engine.local"), {
    method: req.method,
    headers,
    signal,
    ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: "half" } : {}),
  } as RequestInit);
}

async function send(response: Response, res: ServerResponse): Promise<void> {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (!response.body) {
    res.end();
    return;
  }
  res.flushHeaders();
  await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream), res);
}

/** Runs a fetch-style handler on a Node HTTP server. A dropped connection aborts the request. */
export function toListener(handle: (request: Request) => Promise<Response>): RequestListener {
  return (req, res) => {
    const abort = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) abort.abort();
    });
    void (async () => {
      try {
        await send(await handle(toRequest(req, abort.signal)), res);
      } catch (error) {
        if (abort.signal.aborted) return;
        console.error("Request failed:", error instanceof Error ? error.message : error);
        if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json" }).end('{"error":"Something went wrong."}');
        else res.destroy();
      }
    })();
  };
}
