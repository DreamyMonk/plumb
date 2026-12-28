import { DATA_DIR, aiConfigured } from "../config";
import { ingestEndpoint } from "../http/ingest-server";
import { json } from "../http/respond";
import { createRouter } from "../http/router";
import { alertRoutes } from "./alerts";
import { chatRoutes } from "./chats";
import { dashboardRoutes } from "./dashboards";
import { datasetRoutes } from "./datasets";
import { eventRoutes } from "./events";
import { importRoutes } from "./imports";
import { linkRoutes } from "./links";
import { metricRoutes } from "./metrics";
import { predictRoutes } from "./predict";
import { streamRoutes } from "./streams";
import { timelineRoutes } from "./timeline";

/** Everything the app's screens can call. The main process forwards only /api/ paths. */
export const handleApi = createRouter(
  {
    "GET /api/status": () => json({ aiConfigured: aiConfigured(), dataDir: DATA_DIR, ingest: ingestEndpoint() }),
  },
  alertRoutes,
  chatRoutes,
  dashboardRoutes,
  datasetRoutes,
  eventRoutes,
  importRoutes,
  linkRoutes,
  metricRoutes,
  predictRoutes,
  streamRoutes,
  timelineRoutes,
);
