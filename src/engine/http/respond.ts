import { z } from "zod";
import { aiErrorMessage } from "../ai/client";

export type Params = Record<string, string>;
export type Handler = (request: Request, params: Params) => Promise<Response> | Response;

export const json = (data: unknown, status = 200, headers?: HeadersInit) => Response.json(data, { status, headers });

export const notFound = (what: string) => json({ error: `${what} not found.` }, 404);

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Turns anything a handler throws into a readable answer. */
export function errorResponse(error: unknown): Response {
  if (error instanceof z.ZodError) return json({ error: "That request was not valid." }, 400);
  return json({ error: aiErrorMessage(error) }, 400);
}

/** Streams newline-delimited JSON. Closing the page or pressing Stop aborts `signal`. */
export function ndjson<E>(request: Request, run: (emit: (event: E) => void, signal: AbortSignal) => Promise<void>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let open = true;
      const emit = (event: E) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      try {
        await run(emit, request.signal);
      } finally {
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by a disconnect.
        }
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
