import { z } from "zod";
import { forecastTable, scoreModel, trainTable } from "../analysis/analytics";
import { json } from "../http/respond";
import type { Routes } from "../http/router";
import { models } from "../storage/store";
import { seriesBody } from "./series";

const forecastBody = seriesBody.extend({ horizon: z.number().int().positive().nullish() });
const trainBody = z.object({ table: z.string(), target: z.string(), features: z.array(z.string()).nullish() });
const scoreBody = z.object({ inputs: z.array(z.record(z.string(), z.unknown())).min(1).max(1000) });

export const predictRoutes: Routes = {
  "POST /api/predict/forecast": async (request) => json(await forecastTable(forecastBody.parse(await request.json()))),

  "POST /api/predict/train": async (request) => json(await trainTable(trainBody.parse(await request.json()))),

  "GET /api/predict/models": async () => {
    const list = await models.list();
    return json(list.map((m) => m.summary).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  },

  "POST /api/predict/models/:id": async (request, { id }) => {
    const { inputs } = scoreBody.parse(await request.json());
    const { results } = await scoreModel(id, inputs);
    return json({ results });
  },

  "DELETE /api/predict/models/:id": async (_request, { id }) => {
    await models.remove(id);
    return json({ ok: true });
  },
};
