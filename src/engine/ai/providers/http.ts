import http from "node:http";
import https from "node:https";
import { setTimeout as sleep } from "node:timers/promises";
import { AiError, NO_TOOLS, type Connection } from "./types";

// Node's own client rather than fetch, which gives up after five minutes without an
// answer. A model on a slow computer can need longer than that to start.

const RETRIES = 2;
const MAX_WAIT_MS = 20_000;
const MAX_JSON_BYTES = 50 * 1024 * 1024;

export class AiHttpError extends AiError {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The service's own words, from any of the shapes errors come in. */
export function errorText(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body);
    const first = (Array.isArray(parsed) ? parsed[0] : parsed) as { error?: string | { message?: string }; message?: string };
    const text = typeof first?.error === "string" ? first.error : (first?.error?.message ?? first?.message);
    if (text) return String(text).slice(0, 400);
  } catch {
    // Not JSON: usually an HTML page from a proxy, which helps nobody.
  }
  return "";
}

export function explain({ label, model }: Connection, status: number, detail: string): string {
  if (status === 401 || status === 403 || (status === 400 && /api[ _-]?key/i.test(detail))) return `${label} rejected the API key. Check it in Settings.`;
  if (status === 402 || /insufficient_quota|exceeded your current quota|credit balance/i.test(detail)) return `Your ${label} account has no credit or quota left.`;
  if (/tool/i.test(detail) && /support/i.test(detail)) return NO_TOOLS(model);
  if (status === 404) return `${label} doesn't have the model "${model}", or the address is wrong. Check both in Settings.`;
  if (status === 429) return `${label}'s rate limit was reached. Wait a moment and try again.${detail ? ` (${detail})` : ""}`;
  if (status >= 500) return `${label} had a problem (${status}). Try again in a moment.${detail ? ` (${detail})` : ""}`;
  return `${label} could not process this request${detail ? `: ${detail}` : ` (${status}).`}`;
}

function send(url: URL, method: string, headers: Record<string, string>, body: string | undefined, signal: AbortSignal | undefined): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.protocol === "https:" ? https : http).request(url, { method, headers, signal }, resolve);
    request.once("error", reject);
    request.end(body);
  });
}

async function readAll(response: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_JSON_BYTES) throw new AiError("The AI service sent too much data.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Sends a request and returns the successful response, unread. Busy services are tried again. */
export async function call(connection: Connection, path: string, body?: unknown, signal?: AbortSignal): Promise<http.IncomingMessage> {
  const url = new URL(connection.address.replace(/\/+$/, "") + path);
  const text = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "User-Agent": "Plumb" };
  if (connection.key) headers.Authorization = `Bearer ${connection.key}`;
  if (text !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(text));
  }
  for (let attempt = 0; ; attempt++) {
    let response: http.IncomingMessage;
    try {
      response = await send(url, text === undefined ? "GET" : "POST", headers, text, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (code === "ECONNRESET" && attempt < RETRIES) continue;
      throw new AiError(`Couldn't reach ${connection.label} at ${url.host}. ${url.protocol === "http:" ? "Is it running?" : "Check your internet connection."}`, { cause: error });
    }
    const status = response.statusCode ?? 0;
    if (status >= 200 && status < 300) return response;
    const detail = errorText(await readAll(response));
    const busy = status === 429 || status === 502 || status === 503 || status === 529;
    const wait = Math.max(0, Number(response.headers["retry-after"]) * 1000 || 700 * 2 ** attempt);
    if (busy && attempt < RETRIES && wait <= MAX_WAIT_MS && !/quota/i.test(detail)) {
      await sleep(wait, undefined, { signal });
      continue;
    }
    throw new AiHttpError(explain(connection, status, detail), status);
  }
}

export async function getJson<T>(connection: Connection, path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  const text = await readAll(await call(connection, path, body, signal));
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new AiError(`${connection.label} gave an unexpected answer. Check the address in Settings.`);
  }
}

/** Non-empty lines of a response, as they arrive. */
export async function* lines(response: http.IncomingMessage): AsyncGenerator<string> {
  response.setEncoding("utf8");
  let rest = "";
  for await (const chunk of response as AsyncIterable<string>) {
    const parts = (rest + chunk).split(/\r?\n/);
    rest = parts.pop() ?? "";
    for (const line of parts) if (line) yield line;
  }
  if (rest) yield rest;
}

/** The JSON events of a server-sent event stream. Comments and the closing [DONE] are skipped. */
export async function* events<T>(response: http.IncomingMessage): AsyncGenerator<T> {
  for await (const line of lines(response)) {
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (data && data !== "[DONE]") yield JSON.parse(data) as T;
  }
}
