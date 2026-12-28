import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DuckDBInstance,
  DuckDBTypeId,
  StatementType,
  type DuckDBConnection,
  type DuckDBResultReader,
  type DuckDBValue,
} from "@duckdb/node-api";
import { DATA_DIR } from "../config";
import type { ColumnInfo, QueryData, Row } from "@shared/types";

const QUERY_TIMEOUT_MS = 30_000;
export const MAX_QUERY_ROWS = 5_000;

const NUMERIC_TYPES = new Set<number>([
  DuckDBTypeId.TINYINT,
  DuckDBTypeId.SMALLINT,
  DuckDBTypeId.INTEGER,
  DuckDBTypeId.BIGINT,
  DuckDBTypeId.HUGEINT,
  DuckDBTypeId.UTINYINT,
  DuckDBTypeId.USMALLINT,
  DuckDBTypeId.UINTEGER,
  DuckDBTypeId.UBIGINT,
  DuckDBTypeId.UHUGEINT,
  DuckDBTypeId.FLOAT,
  DuckDBTypeId.DOUBLE,
  DuckDBTypeId.DECIMAL,
]);

// DuckDB allows one read-write process per file, and this is the only one that opens it.
let instance: Promise<DuckDBInstance> | null = null;
let importFolder: string | null = null;

/**
 * The one folder DuckDB may read: big files are copied here as UTF-8, read once by DuckDB's
 * own CSV reader, and deleted. Its name is random for each run and never appears in
 * anything the AI sees, and `safeQuery` refuses SQL that names it or any file function.
 */
export function importDir(): string {
  importFolder ??= path.join(DATA_DIR, "imports", randomBytes(16).toString("hex"));
  return importFolder;
}

/** An import cut short by a crash or a quit leaves its working tables behind. */
async function dropWorkingTables(conn: DuckDBConnection): Promise<void> {
  const found = await conn.runAndReadAll(`SELECT table_name FROM duckdb_tables() WHERE regexp_matches(table_name, '^__(stage|tidied|typed|map)_')`);
  for (const [name] of found.getRows()) await conn.run(`DROP TABLE IF EXISTS ${ident(String(name))}`);
}

function getInstance(): Promise<DuckDBInstance> {
  instance ??= (async () => {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    // Leftovers from an earlier run, such as an import cut off by a crash.
    fs.rmSync(path.join(DATA_DIR, "imports"), { recursive: true, force: true });
    fs.mkdirSync(importDir(), { recursive: true });
    const created = await DuckDBInstance.create(path.join(DATA_DIR, "workspace.duckdb"), {
      autoinstall_known_extensions: "false",
      autoload_known_extensions: "false",
      // Half the computer's memory at most. Bigger work spills to disk.
      memory_limit: `${Math.round(Math.min(4000, os.totalmem() / 2 / 1e6))}MB`,
    });
    // External access is off for the whole instance except the import folder, and the
    // configuration is then locked so no SQL can change either. Network access stays
    // off entirely, and SQL written by the model can't reach any other file.
    const conn = await created.connect();
    try {
      await dropWorkingTables(conn);
      await conn.run(`SET allowed_directories = [${literal(importDir().replace(/\\/g, "/") + "/")}]`);
      await conn.run("SET enable_external_access = false");
      await conn.run("SET lock_configuration = true");
    } finally {
      conn.closeSync();
    }
    return created;
  })();
  // A failed open, such as a locked file, may work on the next try.
  instance.catch(() => (instance = null));
  return instance;
}

/** Opens the database if needed, which also prepares the import folder. */
export async function dbReady(): Promise<void> {
  await getInstance();
}

/** Saves everything to the database file and closes it, before the app quits. */
export async function closeDb(): Promise<void> {
  if (!instance) return;
  const open = await instance.catch(() => null);
  instance = null;
  if (!open) return;
  const conn = await open.connect();
  try {
    await conn.run("CHECKPOINT");
  } catch {
    // A query is still running. The write-ahead log keeps the data safe.
  } finally {
    conn.closeSync();
  }
  open.closeSync();
}

export async function withConnection<T>(fn: (conn: DuckDBConnection) => Promise<T>): Promise<T> {
  const conn = await (await getInstance()).connect();
  try {
    return await fn(conn);
  } finally {
    conn.closeSync();
  }
}

export const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;
export const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

function toData(reader: DuckDBResultReader, maxRows: number, startedAt: number): QueryData {
  const types = reader.columnTypes();
  const names = reader.columnNames();
  const columns: ColumnInfo[] = names.map((name, i) => ({ name, type: types[i].toString() }));
  const numeric = names.filter((_, i) => NUMERIC_TYPES.has(types[i].typeId));
  const rows = reader.getRowObjectsJson() as Row[];
  // The JSON form returns BIGINT and DECIMAL as strings; charts and stats need numbers.
  for (const row of rows) {
    for (const name of numeric) {
      const value = row[name];
      if (typeof value === "string") {
        const n = Number(value);
        row[name] = Number.isNaN(n) ? value : n; // keeps the strings "Infinity"/"NaN" readable
      }
    }
  }
  const truncated = rows.length > maxRows;
  return { columns, rows: truncated ? rows.slice(0, maxRows) : rows, truncated, ms: Date.now() - startedAt };
}

/** Trusted SQL only: statements built by this app with quoted identifiers. */
export async function exec(sql: string): Promise<void> {
  await withConnection(async (conn) => {
    await conn.run(sql);
  });
}

/** Trusted read. Use `safeQuery` for anything that did not come from this app's own code. */
export async function query(sql: string, values?: DuckDBValue[]): Promise<Row[]> {
  return withConnection(async (conn) => {
    const reader = await conn.runAndReadAll(sql, values);
    return toData(reader, Number.MAX_SAFE_INTEGER, Date.now()).rows;
  });
}

export class SqlRejected extends Error {}

// Defense in depth: file functions have no use in analysis SQL, and the import folder
// is the only place DuckDB could read even if one were allowed through.
const FILE_FUNCTIONS = /\b(read_\w+|glob|sniff_csv|parquet_\w+|iceberg_\w+|delta_scan|load|install|attach|copy|export|import)\b\s*[('"]/i;

function refuseFileAccess(sql: string): void {
  const lower = sql.toLowerCase();
  if (FILE_FUNCTIONS.test(sql) || lower.includes(path.basename(importDir()).toLowerCase()) || lower.includes("imports/") || lower.includes("imports\\")) {
    throw new SqlRejected("Queries can't read files. Ask about the tables in the workspace instead.");
  }
}

/**
 * Runs untrusted SQL (model output, saved dashboard specs). It must parse to exactly
 * one SELECT statement. `enable_external_access=false` already blocks file and network
 * access; this additionally blocks every write, and a timeout bounds runaway queries.
 */
export async function safeQuery(sql: string, maxRows = MAX_QUERY_ROWS): Promise<QueryData> {
  refuseFileAccess(sql);
  return withConnection(async (conn) => {
    const startedAt = Date.now();
    const extracted = await conn.extractStatements(sql);
    if (extracted.count !== 1) {
      throw new SqlRejected("Only a single SELECT statement is allowed.");
    }
    const prepared = await extracted.prepare(0);
    if (prepared.statementType !== StatementType.SELECT) {
      throw new SqlRejected("Only SELECT statements are allowed; this workspace is read-only for queries.");
    }
    const timer = setTimeout(() => conn.interrupt(), QUERY_TIMEOUT_MS);
    try {
      const result = await prepared.streamAndReadUntil(maxRows + 1);
      return toData(result, maxRows, startedAt);
    } catch (error) {
      if (String(error).includes("Interrupted")) {
        throw new SqlRejected(`Query stopped after ${QUERY_TIMEOUT_MS / 1000}s. Try aggregating or filtering first.`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  });
}

export async function appendVarcharRows(table: string, columns: string[], rows: (string | null)[][]): Promise<void> {
  await withConnection(async (conn) => {
    await conn.run(`CREATE OR REPLACE TABLE ${ident(table)} (${columns.map((c) => `${ident(c)} VARCHAR`).join(", ")})`);
    const appender = await conn.createAppender(table);
    for (const row of rows) {
      for (const value of row) {
        if (value === null) appender.appendNull();
        else appender.appendVarchar(value);
      }
      appender.endRow();
    }
    appender.flushSync();
    appender.closeSync();
  });
}
