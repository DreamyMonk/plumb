import { errorResponse, json, type Handler, type Params } from "./respond";

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** Keys look like "PATCH /api/alerts/:id". */
export type Routes = Partial<Record<`${Method} /${string}`, Handler>>;

interface Entry {
  method: string;
  segments: string[];
  handler: Handler;
}

const split = (pathname: string) => pathname.split("/").filter(Boolean);

function match(segments: string[], parts: string[]): Params | null {
  if (segments.length !== parts.length) return null;
  const params: Params = {};
  for (const [i, segment] of segments.entries()) {
    if (segment.startsWith(":")) {
      try {
        params[segment.slice(1)] = decodeURIComponent(parts[i]);
      } catch {
        return null; // malformed percent-encoding
      }
    } else if (segment !== parts[i]) return null;
  }
  return params;
}

export function createRouter(...groups: Routes[]): (request: Request) => Promise<Response> {
  const entries: Entry[] = groups.flatMap((group) =>
    Object.entries(group).map(([key, handler]) => {
      const [method, pattern] = key.split(" ");
      return { method, segments: split(pattern), handler: handler as Handler };
    }),
  );
  // Fixed paths win over parameters, so /api/metrics/suggest never reads as an id.
  const params = (entry: Entry) => entry.segments.filter((s) => s.startsWith(":")).length;
  entries.sort((a, b) => params(a) - params(b));

  return async (request) => {
    const parts = split(new URL(request.url).pathname);
    let pathExists = false;
    for (const entry of entries) {
      const found = match(entry.segments, parts);
      if (!found) continue;
      pathExists = true;
      if (entry.method !== request.method) continue;
      try {
        return await entry.handler(request, found);
      } catch (error) {
        return errorResponse(error);
      }
    }
    return pathExists ? json({ error: "Method not allowed." }, 405) : json({ error: "Not found." }, 404);
  };
}
