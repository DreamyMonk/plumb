import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { BOOLEAN, DuckDBScalarFunction, VARCHAR, type DuckDBConnection } from "@duckdb/node-api";
import Papa from "papaparse";
import { dbReady, exec, ident, importDir, literal, query, withConnection } from "../storage/db";
import type { ColumnMeta } from "../analysis/profile";
import type { CleanAction, ColType, Dataset, SourceInfo } from "@shared/types";
import { cleanTable, NULL_TOKEN_LIST, parseDate, parseNumber, quality, toColumnName, variantReplacements, variantsWorthChecking, type CleanColumn } from "./clean";
import { baseTable, finishDataset, ingestTable, releaseId, reserveId } from "./ingest";
import { detectDelimiter, flattenRecord, formatCell } from "./parse";

// Big files never pass through JavaScript row by row; that tops out around ten
// minutes a gigabyte. Instead:
// 1. The file is copied to the import folder as UTF-8 (JSON Lines become CSV).
// 2. Its first rows decide each column's type, exactly as a small file's would.
// 3. DuckDB's own CSV reader loads it, and the same cleaning rules run as SQL.
//    Values in unusual formats fall back to the JavaScript parsers, so the result
//    matches a small file's.
// Nothing here calls the AI.

/** Rows read before deciding column types. A file this short takes the normal path. */
export const SAMPLE_ROWS = 50_000;
export const MAX_LARGE_BYTES = 20 * 1024 ** 3;
/** The start of the file kept in memory for the sample. */
const HEAD_CHARS = 32 * 1024 * 1024;
const MAX_EXAMPLES = 5;
/** Above this many distinct values a column is free text, not categories to tidy. */
const MAX_VARIANT_VALUES = 200_000;

export const isStreamable = (fileName: string) => /\.(csv|tsv|txt|jsonl|ndjson)$/i.test(fileName);

type Cells = (string | null)[];

/** Decodes bytes as they arrive, choosing the encoding from the first megabyte. */
async function* decode(body: AsyncIterable<Uint8Array>, limit: number): AsyncGenerator<string> {
  const head: Uint8Array[] = [];
  let headBytes = 0;
  let decoder: TextDecoder | null = null;
  let total = 0;
  const pick = () => {
    const bytes = Buffer.concat(head);
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le");
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be");
    try {
      // A Windows-1252 export from Excel isn't valid UTF-8, and shows it early.
      new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
      return new TextDecoder("utf-8");
    } catch {
      return new TextDecoder("windows-1252");
    }
  };
  for await (const chunk of body) {
    total += chunk.byteLength;
    if (total > limit) throw new Error(`This file is over the ${Math.round(limit / 1024 ** 3)} GB limit.`);
    if (decoder) {
      yield decoder.decode(chunk, { stream: true });
      continue;
    }
    head.push(chunk);
    headBytes += chunk.byteLength;
    if (headBytes >= 1024 * 1024) {
      decoder = pick();
      yield decoder.decode(Buffer.concat(head), { stream: true });
    }
  }
  if (decoder) {
    const rest = decoder.decode();
    if (rest) yield rest;
  } else if (head.length > 0) {
    // The whole file was smaller than the first megabyte.
    const all = pick().decode(Buffer.concat(head));
    if (all) yield all;
  }
}

/**
 * The last line break that ends a whole row, or -1. With quotes, a line break inside a
 * quoted CSV field doesn't count; a doubled "" flips twice, so toggling is enough.
 */
function lastRowBreak(text: string, quoted: boolean): number {
  if (!quoted || !text.includes('"')) return text.lastIndexOf("\n");
  let cut = -1;
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 34) inQuotes = !inQuotes;
    else if (code === 10 && !inQuotes) cut = i;
  }
  return cut;
}

/** Groups decoded text into runs of whole lines (JSON Lines only, where quotes can't span lines). */
async function* wholeLines(text: AsyncIterable<string>): AsyncGenerator<string> {
  let carry = "";
  for await (const piece of text) {
    const buffer = carry + piece;
    const cut = lastRowBreak(buffer, false);
    if (cut < 0) {
      carry = buffer;
      continue;
    }
    carry = buffer.slice(cut + 1);
    yield buffer.slice(0, cut);
  }
  if (carry.trim()) yield carry;
}

/** A writable file that waits when the disk is behind, so memory stays flat. */
function fileWriter(file: string) {
  const stream = fs.createWriteStream(file, { encoding: "utf8", highWaterMark: 4 * 1024 * 1024 });
  let failed: Error | null = null;
  stream.on("error", (error) => (failed = error));
  return {
    async write(text: string) {
      if (failed) throw failed;
      // once() also rejects on an error, and removes its listeners either way.
      if (!stream.write(text)) await once(stream, "drain");
    },
    close: () => new Promise<void>((resolve, reject) => stream.end(() => (failed ? reject(failed) : resolve()))),
    /** Stops writing and waits for the file to close, so it can then be deleted. */
    async abandon() {
      if (!stream.closed) {
        const closed = once(stream, "close").catch(() => {});
        stream.destroy();
        await closed;
      }
    },
  };
}

interface Spooled {
  /** The start of the file, for the sample. */
  head: string;
  /** True when `head` is the whole file. */
  complete: boolean;
  ignoredFields: string[];
}

/** Writes CSV text to disk as it arrives. */
async function spoolCsv(text: AsyncIterable<string>, file: string): Promise<Spooled> {
  const out = fileWriter(file);
  let head = "";
  let complete = true;
  try {
    for await (const piece of text) {
      if (head.length < HEAD_CHARS) head += piece;
      else complete = false;
      await out.write(piece);
    }
    await out.close();
  } catch (error) {
    await out.abandon();
    throw error;
  }
  if (head.length > HEAD_CHARS) complete = false;
  return { head, complete, ignoredFields: [] };
}

/** JSON Lines become CSV on the way to disk. The first records decide the fields. */
async function spoolJsonLines(text: AsyncIterable<string>, file: string): Promise<Spooled> {
  const out = fileWriter(file);
  let keys: string[] | null = null;
  let index = new Map<string, number>();
  const ignored = new Set<string>();
  const pending: Record<string, unknown>[] = [];
  let head = "";
  let complete = true;
  const emit = async (rows: Cells[]) => {
    if (rows.length === 0) return;
    const csv = `${Papa.unparse(rows.map((row) => row.map((cell) => cell ?? "")), { newline: "\n" })}\n`;
    if (head.length < HEAD_CHARS) head += csv;
    else complete = false;
    await out.write(csv);
  };
  const toRow = (record: Record<string, unknown>): Cells => {
    const row: Cells = new Array(keys!.length).fill(null);
    for (const [key, value] of Object.entries(record)) {
      const at = index.get(key);
      if (at === undefined) ignored.add(key);
      else row[at] = formatCell(value);
    }
    return row;
  };
  const start = async () => {
    keys = [...new Set(pending.flatMap((record) => Object.keys(record)))];
    index = new Map(keys.map((key, i) => [key, i]));
    await emit([keys, ...pending.map(toRow)]);
    pending.length = 0;
  };
  try {
    let lineNumber = 0;
    for await (const lines of wholeLines(text)) {
      const rows: Cells[] = [];
      for (const line of lines.split("\n")) {
        lineNumber++;
        if (!line.trim()) continue;
        let record: Record<string, unknown>;
        try {
          record = flattenRecord(JSON.parse(line));
        } catch {
          throw new Error(`Line ${lineNumber.toLocaleString("en-US")} is not valid JSON. Big JSON files must have one record per line.`);
        }
        if (keys) rows.push(toRow(record));
        else {
          pending.push(record);
          if (pending.length >= SAMPLE_ROWS) await start();
        }
      }
      await emit(rows);
    }
    if (!keys) await start();
    await out.close();
  } catch (error) {
    await out.abandon();
    throw error;
  }
  if (head.length > HEAD_CHARS) complete = false;
  return { head, complete, ignoredFields: [...ignored] };
}

// SQL versions of the cleaning rules in clean.ts ------------------------------------

/** normalizeCell: invisible characters out, any run of whitespace to one space, trimmed. */
const tidy = (cell: string) =>
  `trim(regexp_replace(regexp_replace(${cell}, '[\\x{200B}-\\x{200D}\\x{FEFF}]', '', 'g'), '[\\s\\x{000B}\\x{00A0}\\x{1680}\\x{2000}-\\x{200A}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}]+', ' ', 'g'))`;
/** Cheap test for cells normalizeCell would change. */
const NEEDS_TIDY = `'^\\s|\\s$|\\s\\s|[\\t\\n\\r\\f\\x{000B}\\x{00A0}\\x{1680}\\x{2000}-\\x{200D}\\x{2028}\\x{2029}\\x{202F}\\x{205F}\\x{3000}\\x{FEFF}]'`;
const NULL_SET = `(${NULL_TOKEN_LIST.map(literal).join(", ")})`;
const isMissing = (cell: string) => `(${cell} IS NULL OR (length(${cell}) <= 9 AND lower(${cell}) IN ${NULL_SET}))`;
const PLAIN_NUMBER = `'[-+]?\\d+(\\.\\d+)?'`;
const GROUPED_NUMBER = `'[-+]?([$€£¥₹]\\s?)?\\d{1,3}(,\\d{3})+(\\.\\d+)?|[-+]?[$€£¥₹]\\s?\\d+(\\.\\d+)?'`;
const ISO_DATE = `'\\d{4}-\\d{2}-\\d{2}'`;
const ISO_DATETIME = `'\\d{4}-\\d{2}-\\d{2}[ T]\\d{2}:\\d{2}(:\\d{2}(\\.\\d+)?)?'`;

/** Converts one tidied cell to its column's type. Common formats stay in SQL. */
function convertSql(cell: string, column: CleanColumn): string {
  switch (column.type) {
    case "integer":
    case "number":
      return column.decimalComma
        ? `CASE WHEN regexp_full_match(${cell}, '[-+]?\\d+') THEN TRY_CAST(${cell} AS DOUBLE) ELSE TRY_CAST(plumb_number(${cell}, true) AS DOUBLE) END`
        : `CASE WHEN regexp_full_match(${cell}, ${PLAIN_NUMBER}) THEN TRY_CAST(${cell} AS DOUBLE)
                WHEN regexp_full_match(${cell}, ${GROUPED_NUMBER}) THEN TRY_CAST(regexp_replace(${cell}, '[$€£¥₹,\\s]', '', 'g') AS DOUBLE)
                ELSE TRY_CAST(plumb_number(${cell}, false) AS DOUBLE) END`;
    case "date":
    case "datetime":
      return `CASE WHEN regexp_full_match(${cell}, ${ISO_DATE}) THEN TRY_CAST(${cell} AS TIMESTAMP)
                   WHEN regexp_full_match(${cell}, ${ISO_DATETIME}) THEN TRY_CAST(replace(${cell}, 'T', ' ') AS TIMESTAMP)
                   ELSE TRY_CAST(plumb_date(${cell}, ${column.dayFirst ? "true" : "false"}) AS TIMESTAMP) END`;
    case "boolean":
      return `CASE WHEN lower(${cell}) IN ('true', 'yes', 'y', 't') THEN true WHEN lower(${cell}) IN ('false', 'no', 'n', 'f') THEN false END`;
    default:
      return cell;
  }
}

/** True when a present value needed reformatting, as the small-file report counts it. */
function reformattedSql(cell: string, column: CleanColumn): string {
  switch (column.type) {
    case "integer":
    case "number":
      return `NOT regexp_full_match(${cell}, ${PLAIN_NUMBER})`;
    case "date":
    case "datetime":
      return `NOT regexp_full_match(${cell}, '\\d{4}-\\d{2}-\\d{2}( \\d{2}:\\d{2}:\\d{2})?')`;
    case "boolean":
      return `${cell} NOT IN ('true', 'false')`;
    default:
      return "false";
  }
}

/** Working types while converting; integers and dates settle at the end. */
const WORKING_TYPE: Record<ColType, string> = { integer: "DOUBLE", number: "DOUBLE", boolean: "BOOLEAN", date: "TIMESTAMP", datetime: "TIMESTAMP", text: "VARCHAR" };
const FINAL_TYPE: Record<ColType, string> = { integer: "BIGINT", number: "DOUBLE", boolean: "BOOLEAN", date: "DATE", datetime: "TIMESTAMP", text: "VARCHAR" };

/** The JavaScript parsers, for values the SQL fast paths don't cover. */
function registerParsers(conn: DuckDBConnection): void {
  const scalar = (name: string, parse: (value: string, flag: boolean) => string | null) =>
    DuckDBScalarFunction.create({
      name,
      returnType: VARCHAR,
      parameterTypes: [VARCHAR, BOOLEAN],
      mainFunction: (_info, input, output) => {
        const values = input.getColumnVector(0);
        const flags = input.getColumnVector(1);
        for (let i = 0; i < input.rowCount; i++) {
          const value = values.getItem(i);
          output.setItem(i, typeof value === "string" ? parse(value, flags.getItem(i) === true) : null);
        }
        output.flush();
      },
    });
  const fns = [
    scalar("plumb_number", (value, decimalComma) => {
      const parsed = parseNumber(value, decimalComma);
      return parsed ? String(parsed.value) : null;
    }),
    scalar("plumb_date", (value, dayFirst) => {
      const parsed = parseDate(value, dayFirst);
      return parsed ? (parsed.time ? `${parsed.date} ${parsed.time}` : parsed.date) : null;
    }),
  ];
  for (const fn of fns) {
    try {
      conn.registerScalarFunction(fn);
    } catch (error) {
      if (!/already exists/i.test(String(error))) throw error;
    }
  }
}

/** Imports one big CSV, TSV or JSON Lines file from a byte stream. */
export async function ingestLargeFile(fileName: string, body: AsyncIterable<Uint8Array>, size: number | null): Promise<Dataset> {
  if (!isStreamable(fileName)) throw new Error("Only CSV, TSV and JSON Lines files can be this big. Save Excel or JSON files as CSV first.");
  const name = fileName.replace(/\.[^.]+$/, "");
  const source: SourceInfo = { kind: "file", name: fileName };
  const isJson = /\.(jsonl|ndjson)$/i.test(fileName);
  await dbReady();
  const file = path.join(importDir(), `${randomUUID()}.csv`);
  try {
    const text = decode(body, MAX_LARGE_BYTES);
    const spooled = isJson ? await spoolJsonLines(text, file) : await spoolCsv(text, file);
    const delimiter = isJson ? "," : detectDelimiter(spooled.head.slice(0, 64 * 1024));
    const sampleText = spooled.complete ? spooled.head : spooled.head.slice(0, Math.max(0, lastRowBreak(spooled.head, true)));
    const parsed = Papa.parse<string[]>(sampleText, { delimiter, skipEmptyLines: false }).data;
    if (spooled.complete && parsed.length <= SAMPLE_ROWS + 1) return await ingestTable({ name, rows: parsed }, source); // small after all
    return await loadWithDuckDb({ name, fileName, file, delimiter, sample: parsed.slice(0, SAMPLE_ROWS + 1), source, size, ignoredFields: spooled.ignoredFields });
  } finally {
    fs.rmSync(file, { force: true });
  }
}

interface LoadInput {
  name: string;
  fileName: string;
  file: string;
  delimiter: string;
  sample: string[][];
  source: SourceInfo;
  size: number | null;
  ignoredFields: string[];
}

async function loadWithDuckDb(input: LoadInput): Promise<Dataset> {
  const { name, fileName, sample } = input;
  const plan = cleanTable(sample);
  if (plan.columns.length === 0) throw new Error(`"${fileName}" has no usable columns.`);
  const width = sample.reduce((max, row) => Math.max(max, row.length), 0);
  const header = Array.from({ length: width }, (_, c) => (sample[plan.report.headerRow]?.[c] ?? "").replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/[\u00A0\s]+/g, " ").trim());

  // Every raw column is kept, even one that was empty in the first rows: it may fill in
  // later. Columns still empty at the end are dropped then.
  const planned = new Map(plan.columns.map((c) => [c.source, c]));
  const usedNames = new Set(plan.columns.map((c) => c.name));
  const columns: CleanColumn[] = [];
  for (let c = 0; c < width; c++) {
    let column = planned.get(c);
    if (!column) {
      let columnName = toColumnName(header[c] ?? "", c);
      for (let i = 2; usedNames.has(columnName); i++) columnName = `${toColumnName(header[c] ?? "", c)}_${i}`;
      usedNames.add(columnName);
      column = { name: columnName, originalName: header[c] || `Column ${c + 1}`, type: "text", values: [], source: c };
    }
    columns.push({ ...column, values: [] });
  }

  const id = await reserveId(name);
  const t = (suffix: string) => ident(`__${suffix}_${id}`);
  const [stage, tidied, typed] = [t("stage"), t("tidied"), t("typed")];
  const maps: string[] = [];
  const raw = (c: number) => ident(`c${c}`);
  const n = (c: number) => ident(`n${c}`);
  /** True when the tidied cell is empty or a placeholder such as "N/A". */
  const m = (c: number) => ident(`m${c}`);
  const out = (column: CleanColumn) => ident(column.name);
  const all = (fn: (c: number) => string, sep = ", ") => Array.from({ length: width }, (_, c) => fn(c)).join(sep);
  try {
    // 1. DuckDB's own reader: every value as text, in file order.
    await exec(`CREATE TABLE ${stage} AS SELECT * FROM read_csv(${literal(input.file.replace(/\\/g, "/"))},
      delim = ${literal(input.delimiter)}, quote = '"', escape = '"', header = false, auto_detect = false,
      columns = {${all((c) => `'c${c}': 'VARCHAR'`)}},
      null_padding = true, strict_mode = false, max_line_size = 16777216)`);

    // 2. Tidy the cells that need it, and sort every row into blank, header, total or
    //    data, all in one pass so no later step works it out again.
    // Cell by cell, so an ordinary row fails on its first cell without building anything.
    const isHeader = all((c) => `lower(coalesce(${n(c)}, '')) = ${literal(header[c].toLowerCase())}`, " AND ");
    const empty = all((c) => `coalesce(${n(c)}, '') = ''`, " AND ");
    const cells = `list_filter([${all(n)}], lambda x: coalesce(x, '') <> '')`;
    // The cheap test first: most rows don't contain the word at all.
    const total = `((${all((c) => `${n(c)} ILIKE '%total%'`, " OR ")}) AND regexp_full_match(lower(${cells}[1]), '(grand\\s*|sub\\s*)?totals?:?') AND len(list_filter(${cells}[2:], lambda x: regexp_full_match(x, ${PLAIN_NUMBER}) OR regexp_full_match(x, ${GROUPED_NUMBER}))) > 0)`;
    await exec(`CREATE TABLE ${tidied} AS
      SELECT *, ${all((c) => `${isMissing(n(c))} AS ${m(c)}`)}, CASE WHEN ${empty} THEN 'empty' WHEN ${isHeader} THEN 'header' WHEN ${total} THEN 'total' END AS __kind
      FROM (SELECT __row, ${all(n)}, ${all((c) => `(${raw(c)} IS DISTINCT FROM ${n(c)})::INT`, " + ")} AS __changed
        FROM (SELECT rowid AS __row, ${all((c) => `${raw(c)}, CASE WHEN regexp_matches(${raw(c)}, ${NEEDS_TIDY}) THEN ${tidy(raw(c))} ELSE ${raw(c)} END AS ${n(c)}`)} FROM ${stage}))`);
    await exec(`DROP TABLE ${stage}`);

    // 3. Everything above the header goes.
    const [{ h }] = await query(`SELECT MIN(__row) AS h FROM ${tidied} WHERE __kind = 'header'`);
    const headerAt = h === null ? -1 : Number(h);
    const classified = `(SELECT * FROM ${tidied} WHERE __row > ${headerAt})`;
    const body = `(SELECT * FROM ${tidied} WHERE __row > ${headerAt} AND __kind IS NULL)`;

    // 4. Counts for the report, in one pass.
    const [counts] = await query(`SELECT COUNT(*) AS rows,
        COUNT(*) FILTER (WHERE __kind = 'empty') AS empty_rows,
        COUNT(*) FILTER (WHERE __kind = 'header') AS repeat_headers,
        COUNT(*) FILTER (WHERE __kind = 'total') AS totals,
        COALESCE(SUM(__changed), 0) AS whitespace,
        ${columns
          .map((col, i) => {
            const cell = n(col.source);
            return `COUNT(*) FILTER (WHERE __kind IS NULL AND NOT ${m(col.source)}) AS p${i},
          COUNT(*) FILTER (WHERE __kind IS NULL AND NOT ${m(col.source)} AND ${reformattedSql(cell, col)}) AS r${i},
          COUNT(*) FILTER (WHERE __kind IS NULL AND ${m(col.source)} AND ${cell} <> '') AS z${i}`;
          })
          .join(",\n")}
      FROM ${classified}`);
    const totalExamples = (await query(`SELECT concat_ws(' | ', ${cells}[1], ${cells}[2], ${cells}[3], ${cells}[4]) AS e FROM ${classified} WHERE __kind = 'total' LIMIT 2`)).map((r) => String(r.e));

    // 5. Convert to types. Unusual formats go to the JavaScript parsers.
    await withConnection(async (conn) => {
      registerParsers(conn);
      await conn.run(`CREATE TABLE ${typed} AS SELECT __row, ${columns
        .map((col) => `CAST(CASE WHEN ${m(col.source)} THEN NULL ELSE ${convertSql(n(col.source), col)} END AS ${WORKING_TYPE[col.type]}) AS ${out(col)}`)
        .join(", ")} FROM ${body}`);
    });

    // Values that didn't fit their column, with examples.
    const [present] = await query(`SELECT ${columns.map((c, i) => `COUNT(${out(c)}) AS v${i}`).join(", ")} FROM ${typed}`);
    const failed = columns.map((_, i) => Number(counts[`p${i}`]) - Number(present[`v${i}`]));
    const failedExamples: string[][] = [];
    for (const [i, col] of columns.entries()) {
      failedExamples[i] =
        failed[i] > 0
          ? (await query(`SELECT DISTINCT left(b.${n(col.source)}, 60) AS v FROM ${body} b JOIN ${typed} x USING (__row) WHERE NOT b.${m(col.source)} AND x.${out(col)} IS NULL LIMIT ${MAX_EXAMPLES}`)).map((r) => String(r.v))
          : [];
    }
    await exec(`DROP TABLE ${tidied}`);

    // Types settle on the whole file: an integer column that later held decimals
    // becomes a number column, a date column that later held times a date-time one.
    const settle = columns.filter((c) => c.type === "integer" || c.type === "date");
    if (settle.length > 0) {
      const [found] = await query(`SELECT ${settle
        .map((c, i) => (c.type === "integer" ? `bool_or(${out(c)} <> trunc(${out(c)}) OR abs(${out(c)}) > 9007199254740991) AS s${i}` : `bool_or(CAST(${out(c)} AS TIME) <> TIME '00:00:00') AS s${i}`))
        .join(", ")} FROM ${typed}`);
      settle.forEach((c, i) => {
        if (found[`s${i}`] === true) c.type = c.type === "integer" ? "number" : "datetime";
      });
    }

    // 6. Spelling variants, judged from value counts.
    const variantActions: CleanAction[] = [];
    let variantCells = 0;
    const joins: string[] = [];
    const selected = new Map(columns.map((c) => [c.name, `s.${out(c)}`]));
    for (const column of columns.filter((c) => c.type === "text")) {
      const c = out(column);
      const [{ d, k }] = await query(`SELECT approx_count_distinct(${c}) AS d, COUNT(${c}) AS k FROM ${typed}`);
      if (!variantsWorthChecking(Number(d), Number(k)) || Number(d) > MAX_VARIANT_VALUES) continue;
      const counted = await query(`SELECT ${c} AS v, COUNT(*) AS k FROM ${typed} WHERE ${c} IS NOT NULL GROUP BY 1`);
      const valueCounts = new Map(counted.map((r) => [String(r.v), Number(r.k)]));
      const { replace, merged } = variantReplacements(valueCounts, Number(k));
      if (replace.size === 0) continue;
      const map = `__map_${id}_${maps.length}`;
      maps.push(map);
      await withConnection(async (conn) => {
        await conn.run(`CREATE TABLE ${ident(map)} ("from" VARCHAR, "to" VARCHAR)`);
        const appender = await conn.createAppender(map);
        for (const [from, to] of replace) {
          appender.appendVarchar(from);
          appender.appendVarchar(to);
          appender.endRow();
        }
        appender.closeSync();
      });
      const alias = `m${maps.length}`;
      joins.push(`LEFT JOIN ${ident(map)} ${alias} ON ${alias}."from" = s.${c}`);
      selected.set(column.name, `COALESCE(${alias}."to", s.${c})`);
      const changedCount = [...replace.keys()].reduce((sum, value) => sum + (valueCounts.get(value) ?? 0), 0);
      variantCells += changedCount;
      variantActions.push({ kind: "variants", title: `Merged spelling variants in ${column.name}`, column: column.name, count: changedCount, examples: merged.slice(0, 4), severity: "info" });
    }

    // 7. Final types; exact duplicate rows go, the first copy keeping its place.
    const casts = columns.map((c) => `CAST(${selected.get(c.name)} AS ${FINAL_TYPE[c.type]}) AS ${out(c)}`).join(", ");
    const names = columns.map(out).join(", ");
    await exec(`CREATE OR REPLACE TABLE ${ident(baseTable(id))} AS
      SELECT ${names} FROM (
        SELECT ${names}, MIN(__row) AS __first FROM (SELECT s.__row, ${casts} FROM ${typed} s ${joins.join(" ")}) GROUP BY ALL
      ) ORDER BY __first`);
    await exec(`DROP TABLE ${typed}`);

    // Columns empty all the way through are dropped, as for a small file.
    const [filled] = await query(`SELECT COUNT(*) AS __rows, ${columns.map((c, i) => `COUNT(${out(c)}) AS c${i}`).join(", ")} FROM ${ident(baseTable(id))}`);
    const rowCount = Number(filled.__rows);
    const emptyColumns = columns.filter((_, i) => Number(filled[`c${i}`]) === 0);
    const kept = columns.filter((_, i) => Number(filled[`c${i}`]) > 0);
    if (kept.length === 0 || rowCount === 0) throw new Error(`"${fileName}" has no usable rows.`);
    for (const column of emptyColumns) await exec(`ALTER TABLE ${ident(baseTable(id))} DROP COLUMN ${out(column)}`);
    await exec(`CREATE OR REPLACE TABLE ${ident(id)} AS SELECT * FROM ${ident(baseTable(id))}`);
    const presentAfter = kept.reduce((sum, c) => sum + Number(filled[`c${columns.indexOf(c)}`]), 0);

    // 8. The report, in the same terms as a small file's.
    const actions: CleanAction[] = [];
    const add = (action: Omit<CleanAction, "severity"> & { severity?: CleanAction["severity"] }) => actions.push({ severity: "info", ...action });
    const bodyRows = Number(counts.rows) - Number(counts.empty_rows) - Number(counts.repeat_headers) - Number(counts.totals);
    add({
      kind: "large_file",
      title: `Read column types from the first ${SAMPLE_ROWS.toLocaleString("en-US")} rows`,
      detail: `${input.size ? `${(input.size / 1024 ** 2).toFixed(0)} MB, loaded` : "Loaded"} by the database's own reader without holding the file in memory. Later values that don't fit a column are blanked and counted below.`,
      count: Number(counts.rows),
    });
    if (Number(counts.whitespace) > 0) add({ kind: "whitespace", title: "Tidied whitespace", detail: "Removed stray spaces and invisible characters.", count: Number(counts.whitespace) });
    for (const action of plan.report.actions.filter((a) => a.kind === "header")) actions.push(action);
    if (Number(counts.empty_rows) > 0) add({ kind: "empty_rows", title: "Removed empty rows", count: Number(counts.empty_rows) });
    if (Number(counts.repeat_headers) > 0) add({ kind: "repeat_headers", title: "Removed repeated header rows", detail: "Common in merged or paginated exports.", count: Number(counts.repeat_headers) });
    if (Number(counts.totals) > 0) add({ kind: "totals", title: "Removed total rows", detail: "They would double-count every sum.", count: Number(counts.totals), examples: totalExamples, severity: "warn" });
    const nullTokens = columns.reduce((sum, _, i) => sum + Number(counts[`z${i}`]), 0);
    if (nullTokens > 0) add({ kind: "null_tokens", title: "Converted placeholders to missing values", detail: 'Text such as "N/A", "-" and "null".', count: nullTokens });
    if (emptyColumns.length > 0) add({ kind: "empty_columns", title: "Dropped empty columns", count: emptyColumns.length, examples: emptyColumns.slice(0, 5).map((c) => c.originalName) });
    const renamed = kept.filter((c) => c.name !== c.originalName).map((c) => `${c.originalName} → ${c.name}`);
    if (renamed.length > 0) add({ kind: "rename", title: "Standardized column names", detail: "Lowercase with underscores, so they work in SQL.", count: renamed.length, examples: renamed.slice(0, 4) });
    const ambiguous = new Set(plan.report.actions.filter((a) => a.kind === "ambiguous_dates").map((a) => a.column));
    let reformatted = 0;
    for (const column of kept) {
      const i = columns.indexOf(column);
      const fixed = Math.max(0, Number(counts[`r${i}`]) - failed[i]);
      reformatted += fixed;
      if (fixed > 0) {
        const what = column.type === "date" || column.type === "datetime" ? "dates" : column.type === "boolean" ? "true/false values" : "numbers";
        add({ kind: "format", title: `Standardized ${what} in ${column.name}`, detail: column.unit ? `Stripped the ${column.unit} symbol and separators.` : undefined, column: column.name, count: fixed });
      }
      if (ambiguous.has(column.name)) {
        add({
          kind: "ambiguous_dates",
          title: `Check the date order in ${column.name}`,
          detail: `Every date in the first rows could be read as day/month or month/day. Assumed ${column.dayFirst ? "day/month" : "month/day"}.`,
          column: column.name,
          count: Number(filled[`c${i}`]),
          severity: "warn",
        });
      }
      if (failed[i] > 0) {
        add({
          kind: "unparseable",
          title: `Blanked values that do not fit ${column.name}`,
          detail: `Column is ${column.type}; these could not be read as ${column.type}.`,
          column: column.name,
          count: failed[i],
          examples: failedExamples[i],
          severity: "warn",
        });
      }
    }
    actions.push(...variantActions);
    if (input.ignoredFields.length > 0) {
      add({ kind: "extra_fields", title: "Ignored fields that first appeared late in the file", detail: "Fields are taken from the first records.", count: input.ignoredFields.length, examples: input.ignoredFields.slice(0, 5), severity: "warn" });
    }
    const duplicates = bodyRows - rowCount;
    if (duplicates > 0) add({ kind: "duplicates", title: "Removed exact duplicate rows", count: duplicates });

    const presentBefore = columns.reduce((sum, _, i) => sum + Number(counts[`p${i}`]), 0);
    const failedTotal = failed.reduce((a, b) => a + b, 0);
    const metas: ColumnMeta[] = kept.map((c) => ({ name: c.name, originalName: c.originalName, type: c.type, unit: c.unit }));
    return await finishDataset({
      id,
      label: name,
      source: input.source,
      columns: metas,
      rowCount,
      report: {
        rowsBefore: Number(counts.rows),
        rowsAfter: rowCount,
        columnsBefore: width,
        columnsAfter: kept.length,
        headerRow: plan.report.headerRow,
        cellsChanged: Number(counts.whitespace) + reformatted + variantCells,
        actions,
        qualityBefore: quality(presentBefore, width * bodyRows, rowCount, bodyRows, presentBefore - reformatted - failedTotal, presentBefore),
        qualityAfter: quality(presentAfter, kept.length * rowCount, rowCount, rowCount, presentAfter, presentAfter),
      },
    });
  } catch (error) {
    await exec(`DROP TABLE IF EXISTS ${ident(id)}`).catch(() => {});
    await exec(`DROP TABLE IF EXISTS ${ident(baseTable(id))}`).catch(() => {});
    throw error;
  } finally {
    for (const table of [stage, tidied, typed, ...maps.map(ident)]) await exec(`DROP TABLE IF EXISTS ${table}`).catch(() => {});
    releaseId(id);
  }
}
