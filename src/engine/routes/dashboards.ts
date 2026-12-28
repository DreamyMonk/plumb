import type { ChartPayload, ChartSpec, Row } from "@shared/types";
import { z } from "zod";
import { aiErrorMessage } from "../ai/client";
import { generateDashboard } from "../ai/dashboard";
import { buildChartSafe } from "../analysis/charts";
import { json, ndjson, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { dashboards, newId } from "../storage/store";

const generateBody = z.object({
  tables: z.array(z.string()).min(1),
  instruction: z.string().max(2000).nullish(),
  replaceId: z.string().nullish(),
});

const patchBody = z.object({
  title: z.string().min(1).optional(),
  widgetOrder: z.array(z.string()).optional(),
  sizes: z.record(z.string(), z.enum(["s", "m", "l"])).optional(),
});

const widgetBody = z.object({
  spec: z.looseObject({ type: z.string(), title: z.string() }),
  rows: z.array(z.record(z.string(), z.unknown())).optional(),
});

type GenerateEvent = { type: "status"; message: string } | { type: "done"; id: string } | { type: "error"; message: string };

export const dashboardRoutes: Routes = {
  "GET /api/dashboards": async () => {
    const list = await dashboards.list();
    return json(list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  },

  "POST /api/dashboards": async (request) => {
    const { title } = z.object({ title: z.string().min(1) }).parse(await request.json());
    const now = new Date().toISOString();
    const dashboard = { id: newId(), title, tables: [], widgets: [], createdAt: now, updatedAt: now };
    await dashboards.save(dashboard);
    return json(dashboard);
  },

  "POST /api/dashboards/generate": async (request) => {
    const parsed = generateBody.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return json({ error: "Choose at least one dataset." }, 400);
    return ndjson<GenerateEvent>(request, async (emit, signal) => {
      try {
        const dashboard = await generateDashboard(parsed.data, (message) => emit({ type: "status", message }), signal);
        emit({ type: "done", id: dashboard.id });
      } catch (error) {
        if (!signal.aborted) emit({ type: "error", message: aiErrorMessage(error) });
      }
    });
  },

  "GET /api/dashboards/:id": async (_request, { id }) => {
    const dashboard = await dashboards.get(id);
    if (!dashboard) return notFound("Dashboard");
    // Charts re-run on every load, so a dashboard always reflects the current data.
    const payloads: ChartPayload[] = await Promise.all(
      dashboard.widgets.map((widget) =>
        widget.spec.sql || widget.spec.timeline ? buildChartSafe(widget.spec) : Promise.resolve({ spec: widget.spec, columns: [], rows: widget.rows ?? [] }),
      ),
    );
    return json({ dashboard, payloads });
  },

  "PATCH /api/dashboards/:id": async (request, { id }) => {
    const dashboard = await dashboards.get(id);
    if (!dashboard) return notFound("Dashboard");
    const input = patchBody.parse(await request.json());
    if (input.title) dashboard.title = input.title;
    if (input.widgetOrder) {
      // Anything missing from the list is removed; unknown ids are ignored.
      dashboard.widgets = input.widgetOrder.flatMap((widgetId) => dashboard.widgets.filter((w) => w.id === widgetId));
    }
    if (input.sizes) {
      for (const widget of dashboard.widgets) widget.size = input.sizes[widget.id] ?? widget.size;
    }
    dashboard.updatedAt = new Date().toISOString();
    await dashboards.save(dashboard);
    return json(dashboard);
  },

  "DELETE /api/dashboards/:id": async (_request, { id }) => {
    await dashboards.remove(id);
    return json({ ok: true });
  },

  "POST /api/dashboards/:id/widgets": async (request, { id }) => {
    const dashboard = await dashboards.get(id);
    if (!dashboard) return notFound("Dashboard");
    const input = widgetBody.parse(await request.json());
    const spec = input.spec as unknown as ChartSpec;
    dashboard.widgets.push({
      id: newId(),
      spec,
      size: spec.type === "kpi" ? "s" : "m",
      rows: spec.sql || spec.timeline ? undefined : (input.rows as Row[]),
    });
    dashboard.updatedAt = new Date().toISOString();
    await dashboards.save(dashboard);
    return json(dashboard);
  },
};
