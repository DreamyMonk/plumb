import { z } from "zod";
import { checkApiKey } from "../ai/client";
import { json } from "../http/respond";
import type { Routes } from "../http/router";
import { importFiles } from "../ingest/import";
import { reportProgress } from "../streams/bus";

/** Called by the main process only. The bridge to the screens never forwards these paths. */
export const internalRoutes: Routes = {
  "POST /internal/import-files": async (request) => {
    const { paths } = z.object({ paths: z.array(z.string().min(1)).min(1).max(1000) }).parse(await request.json());
    return json(await importFiles(paths, reportProgress));
  },

  "POST /internal/check-key": async () => json(await checkApiKey()),
};
