import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dispatchSql, importSql, openSqlDriver, type SqlDispatchMeta, type SqlDriver } from "./index.js";

let dir: string;
let dsn: string;
let driver: SqlDriver;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mavio-import-sql-"));
  const file = join(dir, "t.db");
  dsn = `sqlite://${file}`;
  const db = new Database(file);
  db.exec("CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, score REAL); CREATE TABLE secrets (v TEXT);");
  db.exec("INSERT INTO users (name, score) VALUES ('ana', 1.5), ('budi', 2), ('citra', 3)");
  db.close();
  driver = await openSqlDriver("sqlite", dsn);
});
afterAll(async () => {
  await driver.close();
  await rm(dir, { recursive: true, force: true });
});

const meta = async (name: string): Promise<SqlDispatchMeta> => {
  const bp = await importSql({ dialect: "sqlite", dsn });
  return (bp.tools.find((t) => t.name === name)!.inputSchema as Record<string, unknown>)["x-mavio-sql"] as SqlDispatchMeta;
};

describe("importSql (sqlite)", () => {
  it("builds select and count tools, filtering on the primary key", async () => {
    const bp = await importSql({ dialect: "sqlite", dsn, allowedTables: ["users", "missing"] });
    expect(bp.allowedTables).toEqual(["users"]);
    expect(bp.tools.map((t) => t.name)).toEqual(["select_users", "count_users"]);
    expect((bp.tools[0]!.inputSchema as Record<string, any>).properties.filter_id.type).toBe("integer");
  });

  it("reads rows with filters, limits and offsets", async () => {
    const select = await meta("select_users");
    expect(await dispatchSql(driver, select, { filter_id: 2 })).toMatchObject({ rows: [{ id: 2, name: "budi", score: 2 }] });
    expect(await dispatchSql(driver, select, { limit: 1, offset: 1 })).toMatchObject({ count: 1, limit: 1, offset: 1 });
    expect(await dispatchSql(driver, select, { limit: 9999 })).toMatchObject({ count: 3, limit: 500 });
    expect(await dispatchSql(driver, await meta("count_users"), {})).toEqual({ count: 3 });
  });

  it("binds filter values instead of building SQL from them", async () => {
    expect(await dispatchSql(driver, await meta("select_users"), { filter_id: "1 OR 1=1" })).toMatchObject({ count: 0 });
  });

  it("enforces the table allowlist, safe identifiers and read-only mode", async () => {
    const select = await meta("select_secrets");
    await expect(dispatchSql(driver, select, {}, { allowedTables: ["users"] })).rejects.toThrow(/allowlist/);
    await expect(dispatchSql(driver, { ...select, table: 'x"; DROP TABLE users; --' }, {})).rejects.toThrow(/unsafe identifier/);
    // RETURNING makes the write return rows, so only the read-only pragma can reject it.
    await expect(
      driver.transaction(true, (run) => run("INSERT INTO users (name) VALUES ('x') RETURNING id", [])),
    ).rejects.toThrow(/readonly/i);
  });

  it("rejects an unknown dialect", async () => {
    await expect(openSqlDriver("oracle" as never, dsn)).rejects.toThrow(/unsupported/);
  });
});
