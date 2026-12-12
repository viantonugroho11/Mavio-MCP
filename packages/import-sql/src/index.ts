import pg from "pg";
import mysql from "mysql2/promise";
import Database from "better-sqlite3";
import type { ToolDefinition } from "@mavio/core";
import { MavioError } from "@mavio/core";

export type SqlDialect = "postgres" | "mysql" | "sqlite";

export const SQL_DIALECTS: readonly SqlDialect[] = ["postgres", "mysql", "sqlite"];

export interface SqlBlueprint {
  serverName: string;
  serverVersion: string;
  dialect: SqlDialect;
  dsn: string;
  allowedTables: string[];
  tools: ToolDefinition[];
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  jsonType: string;
  isPk: boolean;
}

export type SqlRow = Record<string, unknown>;
export type SqlRun = (sql: string, params: unknown[]) => Promise<SqlRow[]>;

/**
 * Dialect-neutral handle. Each adapter owns its connection pool (or single
 * connection) and hides the differences in quoting, placeholders, read-only
 * transactions and catalog queries.
 */
export interface SqlDriver {
  readonly dialect: SqlDialect;
  /** Default schema: pg schema, mysql database, sqlite "main". */
  readonly schema: string;
  listTables(): Promise<string[]>;
  listColumns(table: string): Promise<ColumnInfo[]>;
  quote(identifier: string): string;
  qualify(table: string): string;
  placeholder(index: number): string;
  transaction<T>(readOnly: boolean, fn: (run: SqlRun) => Promise<T>): Promise<T>;
  ping(): Promise<void>;
  close(): Promise<void>;
}

export interface OpenSqlOptions {
  schema?: string;
  /** Pool size (pg, mysql). Default 2. */
  max?: number;
  connectTimeoutMs?: number;
}

const PG_JSON: Record<string, string> = {
  integer: "integer",
  smallint: "integer",
  bigint: "integer",
  numeric: "number",
  real: "number",
  "double precision": "number",
  boolean: "boolean",
  text: "string",
  "character varying": "string",
  varchar: "string",
  uuid: "string",
  timestamp: "string",
  "timestamp with time zone": "string",
  "timestamp without time zone": "string",
  date: "string",
  jsonb: "object",
  json: "object",
};

const MYSQL_JSON: Record<string, string> = {
  tinyint: "integer",
  smallint: "integer",
  mediumint: "integer",
  int: "integer",
  integer: "integer",
  bigint: "integer",
  year: "integer",
  decimal: "number",
  numeric: "number",
  float: "number",
  double: "number",
  real: "number",
  json: "object",
};

function sqliteJson(declared: string): string {
  const t = declared.toUpperCase();
  if (t.includes("INT")) return "integer";
  if (/REAL|FLOA|DOUB|NUM|DEC/.test(t)) return "number";
  if (t.includes("BOOL")) return "boolean";
  return "string";
}

const SAFE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function quoteWith(name: string, q: string): string {
  if (!SAFE_IDENT.test(name)) {
    throw new MavioError(`unsafe identifier: ${name}`, "IMPORT_SQL_UNSAFE_IDENT");
  }
  return `${q}${name}${q}`;
}

export async function openSqlDriver(
  dialect: SqlDialect,
  dsn: string,
  opts: OpenSqlOptions = {},
): Promise<SqlDriver> {
  switch (dialect) {
    case "postgres":
      return openPostgres(dsn, opts);
    case "mysql":
      return openMysql(dsn, opts);
    case "sqlite":
      return openSqlite(dsn, opts);
    default:
      throw new MavioError(`unsupported sql dialect: ${String(dialect)}`, "IMPORT_SQL_DIALECT");
  }
}

async function openPostgres(dsn: string, opts: OpenSqlOptions): Promise<SqlDriver> {
  const schema = opts.schema ?? "public";
  const pool = new pg.Pool({
    connectionString: dsn,
    max: opts.max ?? 2,
    connectionTimeoutMillis: opts.connectTimeoutMs,
  });
  const quote = (n: string) => quoteWith(n, '"');
  return {
    dialect: "postgres",
    schema,
    async listTables() {
      const { rows } = await pool.query<{ table_name: string }>(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema = $1 AND table_type = 'BASE TABLE'
         ORDER BY table_name`,
        [schema],
      );
      return rows.map((r) => r.table_name);
    },
    async listColumns(table) {
      const { rows } = await pool.query<{ column_name: string; data_type: string; is_pk: boolean }>(
        `SELECT c.column_name,
                c.data_type,
                EXISTS (
                  SELECT 1 FROM information_schema.table_constraints tc
                  JOIN information_schema.key_column_usage kcu
                    ON kcu.constraint_name = tc.constraint_name
                   AND kcu.table_schema = tc.table_schema
                  WHERE tc.constraint_type = 'PRIMARY KEY'
                    AND tc.table_schema = $1
                    AND tc.table_name = $2
                    AND kcu.column_name = c.column_name
                ) AS is_pk
         FROM information_schema.columns c
         WHERE c.table_schema = $1 AND c.table_name = $2
         ORDER BY c.ordinal_position`,
        [schema, table],
      );
      return rows.map((r) => ({
        name: r.column_name,
        dataType: r.data_type,
        jsonType: PG_JSON[r.data_type] ?? "string",
        isPk: r.is_pk,
      }));
    },
    quote,
    qualify: (t) => `${quote(schema)}.${quote(t)}`,
    placeholder: (i) => `$${i}`,
    async transaction(readOnly, fn) {
      const client = await pool.connect();
      try {
        await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
        const run: SqlRun = async (sql, params) => (await client.query(sql, params)).rows;
        const out = await fn(run);
        await client.query("COMMIT");
        return out;
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },
    async ping() {
      await pool.query("SELECT 1");
    },
    async close() {
      await pool.end();
    },
  };
}

async function openMysql(dsn: string, opts: OpenSqlOptions): Promise<SqlDriver> {
  const url = new URL(dsn);
  const schema = opts.schema ?? decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!schema) {
    throw new MavioError("mysql dsn must include a database name", "IMPORT_SQL_NO_DATABASE");
  }
  const pool = mysql.createPool({
    uri: dsn,
    connectionLimit: opts.max ?? 2,
    connectTimeout: opts.connectTimeoutMs,
  });
  const quote = (n: string) => quoteWith(n, "`");
  return {
    dialect: "mysql",
    schema,
    async listTables() {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT TABLE_NAME AS table_name FROM information_schema.tables
         WHERE table_schema = ? AND table_type = 'BASE TABLE'
         ORDER BY TABLE_NAME`,
        [schema],
      );
      return rows.map((r) => String(r.table_name));
    },
    async listColumns(table) {
      const [rows] = await pool.query<mysql.RowDataPacket[]>(
        `SELECT COLUMN_NAME AS column_name,
                DATA_TYPE AS data_type,
                (COLUMN_KEY = 'PRI') AS is_pk
         FROM information_schema.columns
         WHERE table_schema = ? AND table_name = ?
         ORDER BY ORDINAL_POSITION`,
        [schema, table],
      );
      return rows.map((r) => ({
        name: String(r.column_name),
        dataType: String(r.data_type),
        jsonType: MYSQL_JSON[String(r.data_type).toLowerCase()] ?? "string",
        isPk: Boolean(Number(r.is_pk)),
      }));
    },
    quote,
    qualify: (t) => `${quote(schema)}.${quote(t)}`,
    placeholder: () => "?",
    async transaction(readOnly, fn) {
      const conn = await pool.getConnection();
      try {
        if (readOnly) await conn.query("SET TRANSACTION READ ONLY");
        await conn.beginTransaction();
        const run: SqlRun = async (sql, params) => {
          const [rows] = await conn.query<mysql.RowDataPacket[]>(sql, params);
          return rows as SqlRow[];
        };
        const out = await fn(run);
        await conn.commit();
        return out;
      } catch (err) {
        await conn.rollback().catch(() => undefined);
        throw err;
      } finally {
        conn.release();
      }
    },
    async ping() {
      await pool.query("SELECT 1");
    },
    async close() {
      await pool.end();
    },
  };
}

/** Accepts "sqlite:///abs/path.db", "sqlite://rel.db" or a bare file path. */
function sqlitePath(dsn: string): string {
  return dsn.startsWith("sqlite://") ? dsn.slice("sqlite://".length) : dsn;
}

async function openSqlite(dsn: string, opts: OpenSqlOptions): Promise<SqlDriver> {
  const db = new Database(sqlitePath(dsn), { fileMustExist: true });
  // better-sqlite3 is synchronous, but transactions span awaits: serialize them
  // so two dispatches never interleave on the one connection.
  let chain: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
    const next = chain.then(task);
    chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  return {
    dialect: "sqlite",
    schema: opts.schema ?? "main",
    listTables() {
      return exclusive(async () => {
        const rows = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .all() as Array<{ name: string }>;
        return rows.map((r) => r.name);
      });
    },
    listColumns(table) {
      return exclusive(async () => {
        const rows = db
          .prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`)
          .all() as Array<{ name: string; type: string; pk: number }>;
        return rows.map((r) => ({
          name: r.name,
          dataType: r.type || "TEXT",
          jsonType: sqliteJson(r.type || ""),
          isPk: r.pk > 0,
        }));
      });
    },
    quote: (n) => quoteWith(n, '"'),
    qualify: (t) => quoteWith(t, '"'),
    placeholder: () => "?",
    transaction(readOnly, fn) {
      return exclusive(async () => {
        db.pragma(`query_only = ${readOnly ? 1 : 0}`);
        db.exec("BEGIN");
        try {
          const run: SqlRun = async (sql, params) => db.prepare(sql).all(...params) as SqlRow[];
          const out = await fn(run);
          db.exec("COMMIT");
          return out;
        } catch (err) {
          try {
            db.exec("ROLLBACK");
          } catch {
            // no open transaction
          }
          throw err;
        } finally {
          db.pragma("query_only = 0");
        }
      });
    },
    ping() {
      return exclusive(async () => {
        db.prepare("SELECT 1").get();
      });
    },
    async close() {
      db.close();
    },
  };
}

export async function importSql(input: {
  dialect?: SqlDialect;
  dsn: string;
  allowedTables?: string[];
  schema?: string;
}): Promise<SqlBlueprint> {
  const dialect = input.dialect ?? "postgres";
  const driver = await openSqlDriver(dialect, input.dsn, { schema: input.schema });
  try {
    const allTables = await driver.listTables();
    const allowed = input.allowedTables ?? allTables;
    const filtered = allTables.filter((t) => allowed.includes(t));

    const tools: ToolDefinition[] = [];
    for (const table of filtered) {
      const columns = await driver.listColumns(table);
      if (columns.length === 0) continue;
      tools.push(buildSelectTool(driver, table, columns));
      tools.push(buildCountTool(driver, table));
    }

    return {
      serverName: `sql:${driver.schema}`,
      serverVersion: new Date().toISOString(),
      dialect,
      dsn: input.dsn,
      allowedTables: filtered,
      tools,
    };
  } finally {
    await driver.close();
  }
}

/** Kept for existing callers; same as importSql with dialect "postgres". */
export function importPostgres(input: {
  dsn: string;
  allowedTables?: string[];
  schema?: string;
}): Promise<SqlBlueprint> {
  return importSql({ ...input, dialect: "postgres" });
}

function buildSelectTool(driver: SqlDriver, table: string, columns: ColumnInfo[]): ToolDefinition {
  const schema = driver.schema;
  const properties: Record<string, unknown> = {
    limit: { type: "integer", minimum: 1, maximum: 500, default: 50, description: "row limit (max 500)" },
    offset: { type: "integer", minimum: 0, default: 0 },
  };
  const filterableColumns: string[] = [];
  for (const c of columns) {
    if (c.isPk) {
      properties[`filter_${c.name}`] = { type: c.jsonType, description: `filter by ${c.name} (equality)` };
      filterableColumns.push(c.name);
    }
  }
  return {
    name: `select_${table}`,
    description: `Read rows from ${schema}.${table}`,
    inputSchema: {
      type: "object",
      properties,
      required: [],
      additionalProperties: false,
      "x-mavio-sql": {
        kind: "select",
        schema,
        table,
        columns: columns.map((c) => c.name),
        filterable: filterableColumns,
      },
    },
  };
}

function buildCountTool(driver: SqlDriver, table: string): ToolDefinition {
  const schema = driver.schema;
  return {
    name: `count_${table}`,
    description: `Count rows in ${schema}.${table}`,
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
      "x-mavio-sql": { kind: "count", schema, table },
    },
  };
}

export interface SqlDispatchMeta {
  kind: "select" | "count";
  schema: string;
  table: string;
  columns?: string[];
  filterable?: string[];
}

export async function dispatchSql(
  driver: SqlDriver,
  meta: SqlDispatchMeta,
  args: Record<string, unknown>,
  opts: { readOnly?: boolean; allowedTables?: string[] } = {},
): Promise<unknown> {
  if (opts.allowedTables && !opts.allowedTables.includes(meta.table)) {
    throw new MavioError(`table ${meta.table} not in allowlist`, "SQL_TABLE_DENIED");
  }
  const table = driver.qualify(meta.table);

  return driver.transaction(opts.readOnly ?? true, async (run) => {
    if (meta.kind === "count") {
      const rows = await run(`SELECT COUNT(*) AS c FROM ${table}`, []);
      return { count: Number(rows[0]?.c ?? 0) };
    }
    const columnList = (meta.columns ?? []).map((c) => driver.quote(c)).join(", ") || "*";
    const filters: string[] = [];
    const params: unknown[] = [];
    for (const col of meta.filterable ?? []) {
      const val = args[`filter_${col}`];
      if (val !== undefined) {
        params.push(val);
        filters.push(`${driver.quote(col)} = ${driver.placeholder(params.length)}`);
      }
    }
    const where = filters.length ? `WHERE ${filters.join(" AND ")}` : "";
    const limit = Math.min(500, Math.max(1, Number(args.limit ?? 50)));
    const offset = Math.max(0, Number(args.offset ?? 0));
    const rows = await run(
      `SELECT ${columnList} FROM ${table} ${where} LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    return { rows, count: rows.length, limit, offset };
  });
}
