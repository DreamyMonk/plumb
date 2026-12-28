import { createHash, timingSafeEqual } from "node:crypto";
import http from "node:http";
import { SECRET_HEADER } from "@shared/engine-protocol";
import { toListener } from "./node-adapter";
import { json } from "./respond";

const digest = (value: string) => createHash("sha256").update(value).digest();

/**
 * Serves the app's API on a named pipe (a Unix socket on macOS and Linux), so no network
 * port exists for a browser or another computer to reach. Other programs on this computer
 * could find the pipe, so each request must also carry a secret made fresh on every launch.
 */
export async function startPrivateServer(pipe: string, secret: string, handle: (request: Request) => Promise<Response>): Promise<http.Server> {
  const expected = digest(secret);
  const server = http.createServer(
    toListener(async (request) => {
      if (!timingSafeEqual(digest(request.headers.get(SECRET_HEADER) ?? ""), expected)) return json({ error: "Forbidden." }, 403);
      return handle(request);
    }),
  );
  // Importing a big file can take many minutes before the first byte of the answer.
  server.requestTimeout = 0;
  server.timeout = 0;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(pipe, resolve);
  });
  return server;
}
