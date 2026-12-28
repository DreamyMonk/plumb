import { APP_SCHEME } from "@shared/desktop";
import { net, protocol } from "electron";
import http from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pathToFileURL } from "node:url";
import type { Engine } from "./engine-process";
import { log } from "./log";
import { rendererDir } from "./paths";

const DEV_URL = process.env.ELECTRON_RENDERER_URL;

// Screens can load only what ships with the app. Nothing can be sent to a website,
// even if text from a table or the AI made it onto a page as markup.
const CSP = [
  "default-src 'none'",
  `script-src 'self'${DEV_URL ? " 'unsafe-inline'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${DEV_URL ? ` ${DEV_URL.replace(/^http/, "ws")}` : ""}`,
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** Must run before the app is ready. */
export function registerScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
}

const failure = (status: number, error: string) => Response.json({ error }, { status });

/** Passes an API call to the engine, streaming both ways. */
async function forward(engine: Engine, request: Request, url: URL): Promise<Response> {
  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort());
  const headers: Record<string, string> = {};
  const type = request.headers.get("content-type");
  if (type) headers["content-type"] = type;

  const upstream = await engine.request({ path: url.pathname + url.search, method: request.method, headers, signal: abort.signal });
  const answer = new Promise<http.IncomingMessage>((resolve, reject) => {
    upstream.once("response", resolve);
    upstream.once("error", reject);
  });
  if (request.body) Readable.fromWeb(request.body as unknown as NodeReadableStream).on("error", () => abort.abort()).pipe(upstream);
  else upstream.end();
  const response = await answer;

  const outHeaders = new Headers();
  for (const [name, value] of Object.entries(response.headers)) {
    if (typeof value === "string" && !["connection", "keep-alive", "transfer-encoding"].includes(name)) outHeaders.set(name, value);
  }
  const reader = response[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.next();
        if (done) controller.close();
        else controller.enqueue(new Uint8Array(value as Buffer));
      } catch (error) {
        controller.error(error);
      }
    },
    // Pressing Stop, or closing the page, ends the work in the engine too.
    cancel() {
      abort.abort();
      response.destroy();
    },
  });
  return new Response(body, { status: response.statusCode, headers: outHeaders });
}

async function serveFile(url: URL): Promise<Response> {
  const root = rendererDir();
  const wanted = path.join(root, decodeURIComponent(url.pathname));
  // Paths without a file extension are screens, which index.html draws. The exception is
  // the development server's own scripts, such as /@vite/client.
  const isScript = DEV_URL !== undefined && url.pathname.startsWith("/@");
  const isFile = isScript || (path.extname(url.pathname) !== "" && wanted.startsWith(root + path.sep));
  const file = isFile ? wanted : path.join(root, "index.html");
  const response = DEV_URL ? await net.fetch(new URL(isFile ? url.pathname + url.search : "/index.html", DEV_URL).href) : await net.fetch(pathToFileURL(file).href);
  const headers = new Headers({ "Content-Type": response.headers.get("content-type") ?? "application/octet-stream", "X-Content-Type-Options": "nosniff" });
  if (!isFile) headers.set("Content-Security-Policy", CSP);
  return new Response(response.body, { status: response.status, headers });
}

export function handleScheme(engine: Engine): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== "app") return failure(404, "Not found.");
    if (url.pathname.startsWith("/api/")) {
      try {
        return await forward(engine, request, url);
      } catch (error) {
        if (!request.signal.aborted) log("app", error);
        return failure(503, error instanceof Error ? error.message : "The engine isn't answering. Restart Plumb.");
      }
    }
    try {
      return await serveFile(url);
    } catch {
      return failure(404, "Not found.");
    }
  });
}
