import type { ImportProgress } from "@shared/engine-protocol";
import type { Dataset, EventNote, ImportResult, Metric, SourceInfo } from "@shared/types";
import fs from "node:fs";
import path from "node:path";
import { requestCheck } from "../alerts/runner";
import { samplesDir } from "../config";
import { describeConnection, fetchUrlTables, readRemoteTable, readSqliteFile, type RemoteTable } from "../sources/connectors";
import { events, metrics, newId } from "../storage/store";
import { ingestTable } from "./ingest";
import { ingestLargeFile, isStreamable, MAX_LARGE_BYTES } from "./large";
import { parseFile, type ParsedTable } from "./parse";

/** Above this size, CSV and JSON Lines files go straight to the database's own reader. */
const LARGE_ABOVE = 50 * 1024 * 1024;
const MAX_IN_MEMORY = 200 * 1024 * 1024;
const PROGRESS_EVERY_MS = 150;

type Report = (progress: ImportProgress) => void;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

class Collector {
  readonly result: ImportResult = { datasets: [], errors: [] };

  async add(label: string, work: () => Promise<Dataset>): Promise<void> {
    try {
      this.result.datasets.push(await work());
    } catch (error) {
      this.fail(label, error);
    }
  }

  fail(label: string, error: unknown): void {
    this.result.errors.push({ file: label, message: messageOf(error) });
  }

  finish(): ImportResult {
    for (const dataset of this.result.datasets) requestCheck(dataset.id);
    return this.result;
  }
}

async function* readChunks(file: string, onRead: (bytes: number) => void): AsyncGenerator<Uint8Array> {
  let read = 0;
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) {
    read += (chunk as Buffer).byteLength;
    onRead(read);
    yield chunk as Buffer;
  }
}

/** Imports files chosen by the user, reading them where they are. One bad file doesn't stop the rest. */
export async function importFiles(paths: string[], report: Report): Promise<ImportResult> {
  const collected = new Collector();
  for (const [i, file] of paths.entries()) {
    const name = path.basename(file);
    try {
      const stat = await fs.promises.stat(file);
      if (!stat.isFile()) throw new Error("This is a folder. Choose the files inside it.");
      const progress = (stage: ImportProgress["stage"], readBytes: number) => report({ file: name, index: i + 1, count: paths.length, readBytes, totalBytes: stat.size, stage });
      progress("reading", 0);

      if (isStreamable(name) && stat.size > LARGE_ABOVE) {
        if (stat.size > MAX_LARGE_BYTES) throw new Error(`This file is over the ${MAX_LARGE_BYTES / 1024 ** 3} GB limit.`);
        let last = 0;
        const chunks = readChunks(file, (read) => {
          const now = Date.now();
          if (read >= stat.size) progress("cleaning", read);
          else if (now - last >= PROGRESS_EVERY_MS) {
            last = now;
            progress("reading", read);
          }
        });
        await collected.add(name, () => ingestLargeFile(name, chunks, stat.size));
        continue;
      }

      if (stat.size > MAX_IN_MEMORY) throw new Error("Excel, JSON and SQLite files can be up to 200 MB. Save it as CSV and it can be up to 20 GB.");
      const buffer = await fs.promises.readFile(file);
      progress("cleaning", stat.size);
      const isSqlite = /\.(sqlite3?|db)$/i.test(name);
      const tables: ParsedTable[] = isSqlite ? await readSqliteFile(name, buffer) : parseFile(name, buffer);
      if (tables.length === 0) throw new Error("No data found in this file.");
      const source: SourceInfo = { kind: isSqlite ? "sqlite" : "file", name };
      for (const table of tables) await collected.add(table.sheet ? `${name} (${table.sheet})` : name, () => ingestTable(table, source));
    } catch (error) {
      collected.fail(name, error);
    }
  }
  return collected.finish();
}

export async function importDatabaseTables(kind: "postgres" | "mysql", url: string, tables: RemoteTable[], limit: number): Promise<ImportResult> {
  const collected = new Collector();
  for (const remote of tables) {
    await collected.add(remote.name, async () => ingestTable(await readRemoteTable(kind, url, remote, limit), { kind, name: `${describeConnection(url)} / ${remote.name}` }));
  }
  return collected.finish();
}

export async function importUrl(url: string): Promise<ImportResult> {
  const collected = new Collector();
  for (const table of await fetchUrlTables(url)) {
    await collected.add(table.sheet ?? table.name, () => ingestTable(table, { kind: "url", name: new URL(url).hostname }));
  }
  return collected.finish();
}

const SAMPLES = ["retail_orders.csv", "customers.csv"];

// Two of the three incidents planted in the sample are logged. The July one is left for
// the Timeline to find, and the free shipping launch had no real effect.
const SAMPLE_EVENTS: Pick<EventNote, "date" | "title" | "detail" | "category">[] = [
  { date: "2025-11-28", title: "Black Friday campaign", detail: "25% off electronics online", category: "promotion" },
  { date: "2026-03-12", title: "Checkout outage", detail: "Online orders failed all day", category: "incident" },
  { date: "2026-05-04", title: "Free shipping launched", category: "release" },
];

export async function importSamples(): Promise<ImportResult> {
  const collected = new Collector();
  for (const name of SAMPLES) {
    const buffer = await fs.promises.readFile(path.join(samplesDir(), name));
    for (const table of parseFile(name, buffer)) await collected.add(name, () => ingestTable(table, { kind: "sample", name }));
  }
  const idOf = (label: string) => collected.result.datasets.find((d) => d.label === label)?.id ?? label;

  const orders = idOf("retail_orders");
  const existing = await events.list();
  for (const event of SAMPLE_EVENTS) {
    if (existing.some((e) => e.date === event.date && e.title === event.title)) continue;
    await events.save({ ...event, id: newId(), table: orders, source: "sample", createdAt: new Date().toISOString() });
  }

  const sampleMetrics: Pick<Metric, "name" | "description" | "table" | "expression" | "format" | "currency">[] = [
    { name: "Net revenue", description: "Revenue from orders that weren't returned", table: orders, expression: "SUM(revenue) FILTER (WHERE NOT returned)", format: "currency", currency: "$" },
    { name: "Churn rate", description: "Share of customers who left", table: idOf("customers"), expression: "AVG(CASE WHEN churned THEN 100.0 ELSE 0 END)", format: "percent" },
  ];
  const existingMetrics = await metrics.list();
  for (const metric of sampleMetrics) {
    if (existingMetrics.some((m) => m.name === metric.name)) continue;
    const now = new Date().toISOString();
    await metrics.save({ ...metric, id: newId(), source: "sample", createdAt: now, updatedAt: now });
  }
  return collected.finish();
}
