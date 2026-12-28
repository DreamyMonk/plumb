import { z } from "zod";
import { addLink, dismissLink, getLinks } from "../analysis/links";
import { json } from "../http/respond";
import type { Routes } from "../http/router";

const linkBody = z.object({ fromTable: z.string(), fromColumn: z.string(), toTable: z.string(), toColumn: z.string() });

export const linkRoutes: Routes = {
  "GET /api/links": async () => json(await getLinks()),

  "POST /api/links": async (request) => {
    const input = linkBody.parse(await request.json());
    if (input.fromTable === input.toTable) return json({ error: "Choose two different tables." }, 400);
    return json(await addLink(input));
  },

  "POST /api/links/dismiss": async (request) => {
    const { id } = z.object({ id: z.string() }).parse(await request.json());
    await dismissLink(id);
    return json({ ok: true });
  },
};
