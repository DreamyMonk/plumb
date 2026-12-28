import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plumb-large-"));
let large: typeof import("@engine/ingest/large");
let db: typeof import("@engine/storage/db");

/** Sends text in awkward 7 KB pieces, splitting rows and multi-byte characters. */
async function* chunked(text: string | Buffer): AsyncGenerator<Uint8Array> {
  const bytes = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  for (let i = 0; i < bytes.length; i += 7000) yield bytes.subarray(i, i + 7000);
}

beforeAll(async () => {
  process.env.PLUMB_DATA_DIR = dir;
  large = await import("@engine/ingest/large");
  db = await import("@engine/storage/db");
});

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("big CSV files", () => {
  const n = 60_000; // more than the 50,000 rows used to decide types
  let csv = "Sales export – Café Nord\n\nOrder ID,City,Amount,Qty,Day,Late note\n";
  for (let i = 1; i <= n; i++) {
    const city = i % 3 === 0 ? "New York" : i % 3 === 1 ? "Zürich" : "Oslo";
    const amount = i === 55_000 ? "abc" : `$${(i % 100) + 1}.50`;
    const qty = i > 52_000 && i % 1000 === 0 ? "2.5" : String(i % 7); // decimals only appear late
    const day = i > 51_000 && i % 500 === 0 ? `2026-01-${String((i % 28) + 1).padStart(2, "0")} 13:45:00` : `2026-01-${String((i % 28) + 1).padStart(2, "0")}`;
    const late = i > 50_500 ? "filled later" : "";
    csv += `O${i},  ${city} ,${amount},${qty},${day},${late}\n`;
    if (i === 30_000) csv += "Order ID,City,Amount,Qty,Day,Late note\n"; // a pasted second export
    if (i === 40_000) csv += "N/A,new york,$9.50,1,2026-01-02,\n"; // a variant spelling
    if (i === 45_000) csv += ",,,,,\n";
  }
  csv += `O5,Oslo,$6.50,5,2026-01-06,\n`; // an exact duplicate of row 5
  csv += "Total,,999999,,,\n";

  it("loads every row with the same cleaning as a small file", async () => {
    const dataset = await large.ingestLargeFile("sales.csv", chunked(csv), Buffer.byteLength(csv));
    expect(dataset.rowCount).toBe(n + 1); // 60,000 orders plus the variant row; the duplicate, total, blank and repeated header are gone
    const types = Object.fromEntries(dataset.columns.map((c) => [c.name, c.type]));
    expect(types).toEqual({ order_id: "text", city: "text", amount: "number", qty: "number", day: "datetime", late_note: "text" });

    const [stats] = await db.query(`SELECT
      COUNT(*) FILTER (WHERE city = 'New York') AS ny,
      COUNT(*) FILTER (WHERE city = 'new york') AS lower_ny,
      COUNT(*) FILTER (WHERE amount IS NULL) AS no_amount,
      MAX(qty) AS max_qty,
      COUNT(*) FILTER (WHERE late_note IS NOT NULL) AS late,
      COUNT(*) FILTER (WHERE order_id IS NULL) AS na_ids,
      COUNT(*) FILTER (WHERE city LIKE 'Z%rich') AS zurich
      FROM sales`);
    expect(Number(stats.ny)).toBe(n / 3 + 1); // the variant was merged into the common spelling
    expect(Number(stats.lower_ny)).toBe(0);
    expect(Number(stats.no_amount)).toBe(1); // "abc" didn't fit a number column
    expect(Number(stats.max_qty)).toBe(6);
    expect(Number(stats.late)).toBe(n - 50_500); // a column empty in the first rows still loaded
    expect(Number(stats.na_ids)).toBe(1); // "N/A" became a missing value
    expect(Number(stats.zurich)).toBe(n / 3); // accents survived being split across chunks

    const kinds = dataset.report.actions.map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(["large_file", "header", "empty_rows", "repeat_headers", "totals", "null_tokens", "unparseable", "variants", "duplicates", "whitespace"]));
    expect(dataset.report.actions.find((a) => a.kind === "unparseable")).toMatchObject({ column: "amount", count: 1, examples: ["abc"] });
    expect(dataset.report.actions.find((a) => a.kind === "duplicates")?.count).toBe(1);
    expect(dataset.report.rowsAfter).toBe(n + 1);
  });

  it("keeps rows in file order", async () => {
    const rows = await db.query(`SELECT order_id FROM sales LIMIT 3`);
    expect(rows.map((r) => r.order_id)).toEqual(["O1", "O2", "O3"]);
  });

  it("leaves no working tables behind", async () => {
    const tables = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE '__stage%' OR table_name LIKE '__map%'`);
    expect(tables).toHaveLength(0);
  });

  it("hands a short file to the normal path", async () => {
    const dataset = await large.ingestLargeFile("tiny.csv", chunked("a,b\n1,x\n2,y\n"), null);
    expect(dataset.rowCount).toBe(2);
    expect(dataset.report.actions.some((a) => a.kind === "large_file")).toBe(false);
  });

  it("reads a Windows-1252 export", async () => {
    const text = `name,amount\n${Array.from({ length: n }, (_, i) => `Café ${i % 5},${i}`).join("\n")}\n`;
    const dataset = await large.ingestLargeFile("legacy.csv", chunked(Buffer.from(text, "latin1")), null);
    const [{ k }] = await db.query(`SELECT COUNT(*) AS k FROM ${dataset.id} WHERE name = 'Café 1'`);
    expect(Number(k)).toBe(n / 5);
  });

  it("refuses a file type it can't stream", async () => {
    await expect(large.ingestLargeFile("book.xlsx", chunked("x"), null)).rejects.toThrow(/Save Excel or JSON files as CSV/);
  });

  it("cleans up after a broken upload", async () => {
    async function* broken(): AsyncGenerator<Uint8Array> {
      yield* chunked(csv.slice(0, 3_000_000));
      throw new Error("connection lost");
    }
    await expect(large.ingestLargeFile("broken.csv", broken(), null)).rejects.toThrow(/connection lost/);
    const tables = await db.query(`SELECT table_name FROM information_schema.tables WHERE table_name LIKE '%broken%'`);
    expect(tables).toHaveLength(0);
  });
});

describe("big JSON Lines files", () => {
  it("streams one record per line, nested fields flattened", async () => {
    let text = "";
    for (let i = 1; i <= 55_000; i++) text += JSON.stringify({ id: i, user: { country: i % 2 ? "DE" : "FR" }, amount: i % 10, ...(i > 54_000 ? { extra: 1 } : {}) }) + "\n";
    const dataset = await large.ingestLargeFile("events.jsonl", chunked(text), null);
    expect(dataset.rowCount).toBe(55_000);
    expect(dataset.columns.map((c) => c.name)).toEqual(["id", "user_country", "amount"]);
    expect(dataset.report.actions.find((a) => a.kind === "extra_fields")).toMatchObject({ count: 1, examples: ["extra"] });
  });

  it("names the line that isn't JSON", async () => {
    const text = Array.from({ length: 60_000 }, (_, i) => (i === 59_000 ? "{oops" : JSON.stringify({ i }))).join("\n");
    await expect(large.ingestLargeFile("bad.ndjson", chunked(text), null)).rejects.toThrow(/Line 59,001 is not valid JSON/);
  });
});

describe("file access stays closed", () => {
  it("refuses file functions and the import folder in analysis SQL", async () => {
    const folder = db.importDir().replace(/\\/g, "/");
    for (const sql of [
      `SELECT * FROM read_csv('${folder}/x.csv')`,
      `SELECT * FROM glob('${folder}/*')`,
      `SELECT * FROM '${folder}/x.csv'`,
      `SELECT * FROM read_text('C:/Windows/win.ini')`,
    ]) {
      await expect(db.safeQuery(sql)).rejects.toThrow(/can't read files/);
    }
  });

  it("blocks every other file even for the app's own SQL", async () => {
    const outside = path.join(dir, "outside.csv").replace(/\\/g, "/");
    fs.writeFileSync(outside, "secret\n1\n");
    await expect(db.query(`SELECT * FROM read_csv('${outside}')`)).rejects.toThrow(/Permission/);
    await expect(db.query(`SELECT * FROM read_csv('${db.importDir().replace(/\\/g, "/")}/../../outside.csv')`)).rejects.toThrow(/Permission/);
  });

  it("can't be reopened by SQL", async () => {
    await expect(db.exec(`SET enable_external_access = true`)).rejects.toThrow(/lock/i);
    await expect(db.exec(`SET allowed_directories = ['C:/']`)).rejects.toThrow(/lock/i);
  });

  it("removes the uploaded copy once it's loaded", async () => {
    expect(fs.readdirSync(db.importDir())).toEqual([]);
  });
});
