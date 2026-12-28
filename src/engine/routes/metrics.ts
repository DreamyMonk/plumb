import type { Metric } from "@shared/types";
import { z } from "zod";
import { suggestMetrics } from "../ai/metrics";
import { requestCheck } from "../alerts/runner";
import { evaluateMetric } from "../analysis/metrics";
import { json, messageOf, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { datasets, metrics, newId } from "../storage/store";

const metricBody = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(300).optional(),
  table: z.string(),
  expression: z.string().trim().min(1).max(2000),
  format: z.enum(["number", "currency", "percent"]).optional(),
  currency: z.string().max(4).optional(),
});

/** Each metric comes back with its current value, or the reason it can't be calculated. */
async function withValue(metric: Metric) {
  try {
    return { ...metric, value: await evaluateMetric(metric.table, metric.expression) };
  } catch (error) {
    return { ...metric, value: null, error: messageOf(error) };
  }
}

export const metricRoutes: Routes = {
  "GET /api/metrics": async () => {
    const list = await metrics.list();
    return json(await Promise.all(list.sort((a, b) => a.name.localeCompare(b.name)).map(withValue)));
  },

  "POST /api/metrics": async (request) => {
    const input = metricBody.parse(await request.json());
    if (!(await datasets.get(input.table))) return json({ error: "Choose an existing table." }, 400);
    if ((await metrics.list()).some((m) => m.name.toLowerCase() === input.name.toLowerCase())) return json({ error: `A metric called "${input.name}" already exists.` }, 400);
    const value = await evaluateMetric(input.table, input.expression); // refuses anything that isn't one number
    const now = new Date().toISOString();
    const metric: Metric = { ...input, id: newId(), source: "user", createdAt: now, updatedAt: now };
    await metrics.save(metric);
    requestCheck(input.table);
    return json({ ...metric, value });
  },

  "POST /api/metrics/preview": async (request) => {
    const { table, expression } = z.object({ table: z.string(), expression: z.string().max(2000) }).parse(await request.json());
    return json({ value: await evaluateMetric(table, expression) });
  },

  "POST /api/metrics/suggest": async (request) => {
    const { table } = z.object({ table: z.string() }).parse(await request.json());
    const dataset = await datasets.get(table);
    return dataset ? json(await suggestMetrics(dataset, request.signal)) : notFound("Table");
  },

  "PATCH /api/metrics/:id": async (request, { id }) => {
    const metric = await metrics.get(id);
    if (!metric) return notFound("Metric");
    const input = metricBody.parse(await request.json());
    const value = await evaluateMetric(input.table, input.expression);
    const next = { ...metric, ...input, updatedAt: new Date().toISOString() };
    await metrics.save(next);
    return json({ ...next, value });
  },

  "DELETE /api/metrics/:id": async (_request, { id }) => {
    await metrics.remove(id);
    return json({ ok: true });
  },
};
