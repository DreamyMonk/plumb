import { z } from "zod";
import { buildTimeline, explainPeriod, measureImpact } from "../analysis/timeline";
import { json } from "../http/respond";
import type { Routes } from "../http/router";
import { seriesBody } from "./series";

const explainBody = seriesBody.extend({ date: z.string() });
const impactBody = seriesBody.extend({ eventId: z.string().nullish(), date: z.string().nullish(), window: z.number().int().positive().nullish() });

export const timelineRoutes: Routes = {
  "POST /api/timeline": async (request) => json(await buildTimeline(seriesBody.parse(await request.json()))),
  "POST /api/timeline/explain": async (request) => json(await explainPeriod(explainBody.parse(await request.json()))),
  "POST /api/timeline/impact": async (request) => json(await measureImpact(impactBody.parse(await request.json()))),
};
