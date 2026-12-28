import { z } from "zod";
import { json } from "../http/respond";
import type { Routes } from "../http/router";
import { importDatabaseTables, importSamples, importUrl } from "../ingest/import";
import { DEFAULT_ROW_LIMIT, listRemoteTables } from "../sources/connectors";

const remoteTable = z.object({ schema: z.string().optional(), name: z.string(), rows: z.number().nullable(), kind: z.enum(["table", "view"]) });

const databaseBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), kind: z.enum(["postgres", "mysql"]), url: z.string() }),
  z.object({ action: z.literal("import"), kind: z.enum(["postgres", "mysql"]), url: z.string(), tables: z.array(remoteTable), limit: z.number().int().positive().optional() }),
]);

// Files are not here on purpose: screens can't name a path. They hand the chosen files to
// the preload bridge, which passes their paths to /internal/import-files itself.
export const importRoutes: Routes = {
  "POST /api/samples": async () => json(await importSamples()),

  // The connection string is used for this request only. It is never written to disk.
  "POST /api/sources/db": async (request) => {
    const input = databaseBody.parse(await request.json());
    if (input.action === "list") return json({ tables: await listRemoteTables(input.kind, input.url) });
    return json(await importDatabaseTables(input.kind, input.url, input.tables, input.limit ?? DEFAULT_ROW_LIMIT));
  },

  "POST /api/sources/url": async (request) => {
    const { url } = z.object({ url: z.string() }).parse(await request.json());
    return json(await importUrl(url));
  },
};
