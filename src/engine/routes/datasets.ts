import { csvCell } from "@shared/format";
import type { Dataset, Row, TransformOp } from "@shared/types";
import * as XLSX from "xlsx";
import { z } from "zod";
import { aiSuggestions } from "../ai/suggest";
import { requestCheck } from "../alerts/runner";
import { json, notFound } from "../http/respond";
import type { Routes } from "../http/router";
import { applyTransform, removeDataset, undoTransform } from "../ingest/ingest";
import { ensureDetected } from "../privacy/policy";
import { ident, query, withConnection } from "../storage/db";
import { datasets } from "../storage/store";
import { withTableLock } from "../streams/lock";

const EXPORT_PAGE = 50_000;
const EXCEL_MAX_ROWS = 1_048_575;

const transformOp = z.discriminatedUnion("op", [
  z.object({ op: z.literal("fill_missing"), column: z.string(), strategy: z.enum(["median", "mean", "mode", "constant", "forward_fill"]), value: z.string().optional() }),
  z.object({ op: z.literal("map_values"), column: z.string(), mapping: z.array(z.object({ from: z.string(), to: z.string() })) }),
  z.object({ op: z.literal("drop_column"), column: z.string() }),
  z.object({ op: z.literal("rename_column"), column: z.string(), newName: z.string().min(1) }),
  z.object({ op: z.literal("cast_type"), column: z.string(), to: z.enum(["number", "date", "text", "boolean"]) }),
  z.object({ op: z.literal("drop_rows"), column: z.string(), condition: z.enum(["is_null", "outlier"]) }),
]);
const transformBody = z.union([z.object({ transform: transformOp }), z.object({ undo: z.literal(true) })]);

const privacyBody = z.object({ column: z.string(), mode: z.enum(["mask", "allow", "auto"]) });

const attachment = (fileName: string, type: string) => ({ "Content-Type": type, "Content-Disposition": `attachment; filename="${fileName}"` });

async function exportExcel(dataset: Dataset, names: string[]): Promise<Response> {
  if (dataset.rowCount > EXCEL_MAX_ROWS) return json({ error: "This table is too large for Excel. Export it as CSV." }, 400);
  const sheet = XLSX.utils.json_to_sheet(await query(`SELECT * FROM ${ident(dataset.id)}`), { header: names });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Data");
  const buffer: Buffer = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  return new Response(new Uint8Array(buffer), { headers: attachment(`${dataset.id}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") });
}

function exportCsv(dataset: Dataset, names: string[]): Response {
  const encoder = new TextEncoder();
  let offset = 0;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`${names.map(csvCell).join(",")}\r\n`));
    },
    async pull(controller) {
      const rows = await query(`SELECT * FROM ${ident(dataset.id)} LIMIT ${EXPORT_PAGE} OFFSET ${offset}`);
      if (rows.length === 0) {
        controller.close();
        return;
      }
      offset += rows.length;
      const text = rows.map((row) => names.map((n) => csvCell(row[n])).join(",")).join("\r\n");
      controller.enqueue(encoder.encode(`${text}\r\n`));
    },
  });
  return new Response(stream, { headers: attachment(`${dataset.id}.csv`, "text/csv; charset=utf-8") });
}

export const datasetRoutes: Routes = {
  "GET /api/datasets": async () => {
    const list = await datasets.list();
    return json(list.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  },

  "GET /api/datasets/:id": async (_request, { id }) => {
    const dataset = await datasets.get(id);
    return dataset ? json(await ensureDetected(dataset)) : notFound("Dataset");
  },

  "DELETE /api/datasets/:id": async (_request, { id }) => {
    if (!(await datasets.get(id))) return notFound("Dataset");
    await removeDataset(id);
    return json({ ok: true });
  },

  "GET /api/datasets/:id/export": async (request, { id }) => {
    const dataset = await datasets.get(id);
    if (!dataset) return notFound("Dataset");
    const names = dataset.columns.map((c) => c.name);
    return new URL(request.url).searchParams.get("format") === "xlsx" ? exportExcel(dataset, names) : exportCsv(dataset, names);
  },

  "POST /api/datasets/:id/privacy": async (request, { id }) => {
    // The user's choice for one column: always mask, never mask, or follow detection.
    const { column, mode } = privacyBody.parse(await request.json());
    const next = await withTableLock(`table:${id}`, async () => {
      const dataset = await datasets.get(id);
      if (!dataset || !dataset.columns.some((c) => c.name === column)) return null;
      const privacy = { ...dataset.privacy };
      if (mode === "auto") delete privacy[column];
      else privacy[column] = mode;
      const updated = { ...dataset, privacy };
      await datasets.save(updated);
      return updated;
    });
    return next ? json(next) : notFound("Column");
  },

  "GET /api/datasets/:id/rows": async (request, { id }) => {
    const dataset = await datasets.get(id);
    if (!dataset) return notFound("Dataset");

    const options = new URL(request.url).searchParams;
    const limit = Math.min(Number(options.get("limit") ?? 50) || 50, 500);
    const offset = Math.max(Number(options.get("offset") ?? 0) || 0, 0);
    const sort = options.get("sort");
    const direction = options.get("dir") === "desc" ? "DESC" : "ASC";
    const search = options.get("q")?.trim();

    // Sort columns are checked against the catalog; the search term is a bound parameter.
    const order = sort && dataset.columns.some((c) => c.name === sort) ? `ORDER BY ${ident(sort)} ${direction} NULLS LAST` : "";
    const searchable = dataset.columns.filter((c) => c.type === "text").map((c) => `${ident(c.name)} ILIKE $1`);
    const where = search && searchable.length ? `WHERE ${searchable.join(" OR ")}` : "";
    const values = where ? [`%${search}%`] : [];
    const table = ident(id);

    const result = await withConnection(async (conn) => {
      const rows = await conn.runAndReadAll(`SELECT * FROM ${table} ${where} ${order} LIMIT ${Math.trunc(limit)} OFFSET ${Math.trunc(offset)}`, values);
      const count = await conn.runAndReadAll(`SELECT COUNT(*) AS n FROM ${table} ${where}`, values);
      return { rows: rows.getRowObjectsJson() as Row[], total: Number((count.getRowObjectsJson()[0] as Row).n) };
    });
    return json(result);
  },

  "POST /api/datasets/:id/suggest": async (request, { id }) => {
    const dataset = await datasets.get(id);
    return dataset ? json(await aiSuggestions(dataset, request.signal)) : notFound("Dataset");
  },

  "POST /api/datasets/:id/transform": async (request, { id }) => {
    const input = transformBody.parse(await request.json());
    const next = await withTableLock(`table:${id}`, async () => {
      const dataset = await datasets.get(id);
      if (!dataset) return null;
      return "undo" in input ? undoTransform(dataset) : applyTransform(dataset, input.transform as TransformOp);
    });
    if (!next) return notFound("Dataset");
    requestCheck(id);
    return json(next);
  },
};
