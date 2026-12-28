import type { ImportProgress } from "@shared/engine-protocol";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importFiles, importSamples } from "@engine/ingest/import";
import { closeDb, exec, query } from "@engine/storage/db";
import { events, metrics } from "@engine/storage/store";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-files-"));
const file = (name: string, text: string) => {
  const full = path.join(dir, name);
  fs.writeFileSync(full, text);
  return full;
};
afterAll(async () => {
  await closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("importing files from disk", () => {
  it("imports several and reports the bad ones without stopping", async () => {
    const seen: ImportProgress[] = [];
    const good = file("orders.csv", "id,amount\n1,$10\n2,$20\n");
    const result = await importFiles([good, path.join(dir, "missing.csv"), dir, file("notes.json", "{oops"), file("more.csv", "id,city\n1,Oslo\n")], (p) => seen.push(p));
    expect(result.datasets.map((d) => d.label)).toEqual(["orders", "more"]);
    expect(result.errors.map((e) => e.file)).toEqual(["missing.csv", path.basename(dir), "notes.json"]);
    expect(seen.at(-1)).toMatchObject({ file: "more.csv", index: 5, count: 5, stage: "cleaning" });
  });

  it("leaves the original file untouched", async () => {
    const original = file("keep.csv", "a,b\n1,2\n");
    await importFiles([original], () => {});
    expect(fs.readFileSync(original, "utf8")).toBe("a,b\n1,2\n");
  });

  it("streams a file over 50 MB and reports how far it has read", async () => {
    const big = path.join(dir, "big.csv");
    const out = fs.openSync(big, "w");
    const filler = "x".repeat(960);
    fs.writeSync(out, "id,amount,note\n");
    for (let i = 0; i < 60; i++) fs.writeSync(out, Array.from({ length: 1000 }, (_, j) => `${i * 1000 + j},"$1,000.50",${filler}${j}\n`).join(""));
    fs.closeSync(out);
    expect(fs.statSync(big).size).toBeGreaterThan(50 * 1024 * 1024);

    const seen: ImportProgress[] = [];
    const { datasets, errors } = await importFiles([big], (p) => seen.push(p));
    expect(errors).toEqual([]);
    expect(datasets[0].rowCount).toBe(60_000);
    expect(datasets[0].report.actions.some((a) => a.kind === "large_file")).toBe(true);
    expect(seen.at(-1)).toMatchObject({ stage: "cleaning", readBytes: fs.statSync(big).size });
    const [{ s }] = await query(`SELECT SUM(amount) AS s FROM "${datasets[0].id}"`);
    expect(s).toBe(60_000 * 1000.5);
  });
});

describe("an import cut short", () => {
  it("leaves no working tables behind after a restart", async () => {
    const [table] = (await importFiles([file("kept.csv", "a,b\n1,2\n")], () => {})).datasets;
    await exec(`CREATE TABLE "__stage_half" (c0 VARCHAR)`);
    await exec(`CREATE TABLE "__map_half_0" ("from" VARCHAR)`);
    await closeDb();
    expect(await query(`SELECT table_name FROM duckdb_tables() WHERE table_name LIKE '%half%'`)).toEqual([]);
    expect(await query(`SELECT * FROM "${table.id}"`)).toHaveLength(1);
  });
});

describe("sample data", () => {
  let result: Awaited<ReturnType<typeof importSamples>>;
  beforeAll(async () => {
    result = await importSamples();
  });

  it("loads both tables with their events and metrics", async () => {
    expect(result.errors).toEqual([]);
    expect(result.datasets.map((d) => d.label)).toEqual(["retail_orders", "customers"]);
    expect(await events.list()).toHaveLength(3);
    expect((await metrics.list()).map((m) => m.name).sort()).toEqual(["Churn rate", "Net revenue"]);
  });

  it("doesn't repeat events and metrics when loaded twice", async () => {
    await importSamples();
    expect(await events.list()).toHaveLength(3);
    expect(await metrics.list()).toHaveLength(2);
  });
});
