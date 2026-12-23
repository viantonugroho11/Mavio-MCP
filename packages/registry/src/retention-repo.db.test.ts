import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createDb } from "./db.js";
import { runMigrations } from "./migrations.js";
import { RetentionRepository } from "./retention-repo.js";

/** Same rules as space-repo.db.test.ts: needs TEST_POSTGRES_URL and a "test" database. */
const url = process.env.TEST_POSTGRES_URL;
const dbName = url ? new URL(url).pathname.replace(/^\//, "") : "";
const policy = { auditDays: 90, traceDays: 7 };

describe.skipIf(!url)("RetentionRepository against Postgres", () => {
  let db: ReturnType<typeof createDb>;
  const count = async (table: string): Promise<number> =>
    Number((await sql<{ n: string }>`SELECT count(*) AS n FROM ${sql.table(table)}`.execute(db)).rows[0]!.n);

  beforeAll(async () => {
    if (!dbName.includes("test")) throw new Error(`refusing to reset database "${dbName}"`);
    db = createDb(url!);
    await sql`DROP SCHEMA public CASCADE`.execute(db);
    await sql`CREATE SCHEMA public`.execute(db);
    await runMigrations(db as never);
    await sql`INSERT INTO servers (id, workspace_id, project_id, name, source_type, transport)
              VALUES ('s', 'w', 'p', 's', 'openapi', '{}')`.execute(db);
  });
  afterAll(async () => {
    await db?.destroy();
  });
  beforeEach(async () => {
    await sql`TRUNCATE audit_logs, invocation_traces`.execute(db);
    await sql`INSERT INTO audit_logs (at, action, outcome)
              SELECT now() - make_interval(days => d), 'a', 'ok' FROM unnest(ARRAY[1, 89, 91, 92, 93, 400]) d`.execute(db);
    await sql`INSERT INTO invocation_traces
                (timestamp, workspace_id, server_id, tool_name, client_request, backend_request, backend_response, client_response, latency_ms)
              SELECT now() - make_interval(days => d), 'w', 's', 't', '{}', '{}', '{}', '{}', 1
              FROM unnest(ARRAY[1, 6, 8]) d`.execute(db);
  });

  it("deletes only rows past their retention, across several batches", async () => {
    const deleted = await new RetentionRepository(db as never, 2).sweep(policy);
    expect(deleted).toMatchObject({ audit_logs: 4, invocation_traces: 1 });
    expect(await count("audit_logs")).toBe(2);
    expect(await count("invocation_traces")).toBe(2);
  });

  it("keeps everything when retention is 0", async () => {
    const deleted = await new RetentionRepository(db as never).sweep({ auditDays: 0, traceDays: 0 });
    expect(deleted).not.toHaveProperty("audit_logs");
    expect(await count("audit_logs")).toBe(6);
    expect(await count("invocation_traces")).toBe(3);
  });

  it("purges expired Space credentials after a one-day grace", async () => {
    await sql`INSERT INTO principals (id, type, display_name, workspace_id) VALUES ('u', 'user', 'u', 'w')`.execute(db);
    const app = (await sql<{ id: string }>`
      INSERT INTO space_apps (workspace_id, name, owner_principal_id, service_principal_id, type)
      VALUES ('w', 'app', 'u', 'u', 'public') RETURNING id`.execute(db)).rows[0]!.id;
    const grant = (await sql<{ id: string }>`
      INSERT INTO space_grants (app_id, principal_id, scopes) VALUES (${app}, 'u', '{}') RETURNING id`.execute(db)).rows[0]!.id;
    await sql`INSERT INTO space_refresh_tokens (token_hash, grant_id, expires_at)
              SELECT 'r' || h, ${grant}, now() - make_interval(hours => h) FROM unnest(ARRAY[-5, 2, 30]) h`.execute(db);
    await sql`INSERT INTO space_auth_codes (code_hash, grant_id, redirect_uri, code_challenge, expires_at)
              SELECT 'c' || h, ${grant}, 'x', 'x', now() - make_interval(hours => h) FROM unnest(ARRAY[2, 30]) h`.execute(db);
    await sql`INSERT INTO space_tokens (token_hash, app_id, grant_id, principal_id, expires_at)
              SELECT 't' || h, ${app}, ${grant}, 'u', now() - make_interval(hours => h) FROM unnest(ARRAY[-5, 30]) h`.execute(db);
    expect(await new RetentionRepository(db as never).sweep(policy)).toMatchObject({
      space_refresh_tokens: 1,
      space_auth_codes: 1,
      space_tokens: 1,
    });
    expect(await count("space_refresh_tokens")).toBe(2);
  });

  it("lets one replica sweep at a time and releases the lock", async () => {
    const repo = new RetentionRepository(db as never);
    await db.connection().execute(async (other) => {
      await sql`SELECT pg_advisory_lock(7420351119)`.execute(other);
      expect(await repo.sweep(policy)).toBeNull();
      await sql`SELECT pg_advisory_unlock(7420351119)`.execute(other);
    });
    expect(await repo.sweep(policy)).not.toBeNull();
    expect(await repo.sweep(policy)).not.toBeNull();
  });
});
