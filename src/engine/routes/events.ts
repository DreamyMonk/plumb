import type { EventNote } from "@shared/types";
import { z } from "zod";
import { requestCheck } from "../alerts/runner";
import { json } from "../http/respond";
import type { Routes } from "../http/router";
import { events, newId } from "../storage/store";

const eventBody = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  title: z.string().trim().min(1).max(200),
  detail: z.string().max(1000).optional(),
  category: z.enum(["promotion", "incident", "release", "holiday", "pipeline", "other"]),
  table: z.string().nullish(),
});

export const eventRoutes: Routes = {
  "GET /api/events": async () => {
    const list = await events.list();
    return json(list.sort((a, b) => b.date.localeCompare(a.date)));
  },

  "POST /api/events": async (request) => {
    const event: EventNote = { id: newId(), ...eventBody.parse(await request.json()), source: "user", createdAt: new Date().toISOString() };
    await events.save(event);
    requestCheck("events");
    return json(event);
  },

  "DELETE /api/events/:id": async (_request, { id }) => {
    await events.remove(id);
    return json({ ok: true });
  },
};
