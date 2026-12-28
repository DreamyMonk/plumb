import type { AlertRule, NotificationSettingsView } from "@shared/types";
import { z } from "zod";
import { checkAlert, sendTestNotification } from "../alerts/runner";
import { json, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { alertHistory, alerts, newId, notifications } from "../storage/store";

const HISTORY_SHOWN = 100;

const alertBody = z
  .object({
    name: z.string().trim().min(1).max(100),
    kind: z.enum(["threshold", "change", "anomaly", "stale", "incident"]),
    metricId: z.string().nullish(),
    table: z.string().nullish(),
    dateColumn: z.string().nullish(),
    grain: z.enum(["day", "week", "month", "quarter", "year"]).nullish(),
    op: z.enum(["above", "below"]).optional(),
    value: z.number().finite().nullish(),
    changePct: z.number().positive().max(10000).nullish(),
    direction: z.enum(["drop", "rise", "any"]).optional(),
    staleMinutes: z.number().int().min(1).max(60 * 24 * 30).nullish(),
    notifyResolved: z.boolean().default(true),
  })
  .superRefine((input, ctx) => {
    const need = (ok: unknown, message: string) => {
      if (!ok) ctx.addIssue({ code: "custom", message });
    };
    if (["threshold", "change", "anomaly"].includes(input.kind)) {
      need(input.metricId || input.table, "Choose a metric or a table.");
      need(input.dateColumn, "Choose a date column.");
    }
    if (input.kind === "threshold") need(input.value !== null && input.value !== undefined && input.op, "Set a limit.");
    if (input.kind === "change") need(input.changePct, "Set a percentage.");
    if (input.kind === "stale") need(input.table && input.staleMinutes, "Choose a table and a number of minutes.");
  });

const settingsBody = z.object({
  // Empty clears it. The URL is never sent back to the screens.
  webhookUrl: z.string().trim().max(2000).optional(),
  format: z.enum(["slack", "discord", "json"]),
});

async function settingsView(): Promise<NotificationSettingsView> {
  const settings = await notifications.get("notifications");
  return {
    webhookConfigured: Boolean(settings?.webhookUrl),
    webhookHost: settings?.webhookUrl ? new URL(settings.webhookUrl).host : null,
    format: settings?.format ?? "slack",
  };
}

export const alertRoutes: Routes = {
  "GET /api/alerts": async () => {
    const list = await alerts.list();
    return json(list.sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  },

  "POST /api/alerts": async (request) => {
    const parsed = alertBody.safeParse(await request.json());
    if (!parsed.success) return json({ error: parsed.error.issues.map((i) => i.message).join(" ") }, 400);
    const rule: AlertRule = { ...parsed.data, id: newId(), enabled: true, status: "pending", createdAt: new Date().toISOString() };
    await alerts.save(rule);
    return json((await checkAlert(rule.id)) ?? rule);
  },

  "PATCH /api/alerts/:id": async (request, { id }) => {
    const { action } = z.object({ action: z.enum(["pause", "resume", "check"]) }).parse(await request.json());
    const rule = await alerts.get(id);
    if (!rule) return notFound("Alert");
    if (action === "pause") {
      const paused = { ...rule, enabled: false };
      await alerts.save(paused);
      return json(paused);
    }
    if (action === "resume") await alerts.save({ ...rule, enabled: true });
    return json(await checkAlert(id));
  },

  "DELETE /api/alerts/:id": async (_request, { id }) => {
    await alerts.remove(id);
    return json({ ok: true });
  },

  "GET /api/alerts/history": async () => {
    const list = await alertHistory.list();
    return json(list.sort((a, b) => b.at.localeCompare(a.at)).slice(0, HISTORY_SHOWN));
  },

  "GET /api/alerts/settings": async () => json(await settingsView()),

  "PUT /api/alerts/settings": async (request) => {
    const input = settingsBody.parse(await request.json());
    let webhookUrl = (await notifications.get("notifications"))?.webhookUrl;
    if (input.webhookUrl === "") webhookUrl = undefined;
    else if (input.webhookUrl !== undefined) {
      const url = new URL(input.webhookUrl);
      if (url.protocol !== "https:" && url.protocol !== "http:") return json({ error: "Use an http or https URL." }, 400);
      webhookUrl = url.toString();
    }
    await notifications.save({ id: "notifications", webhookUrl, format: input.format });
    return json(await settingsView());
  },

  "POST /api/alerts/settings": async () => json(await sendTestNotification()),
};
