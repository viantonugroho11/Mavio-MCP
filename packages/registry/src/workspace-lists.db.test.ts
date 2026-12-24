import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createDb } from "./db.js";
import { runMigrations } from "./migrations.js";
import { PlaygroundRepository } from "./playground-repo.js";
import { TraceRepository } from "./trace-repo.js";

/** Same rules as space-repo.db.test.ts: needs TEST_POSTGRES_URL and a "test" database. */
const url = process.env.TEST_POSTGRES_URL;
const dbName = url ? new URL(url).pathname.replace(/^\//, "") : "";

describe.skipIf(!url)("lists limited to a workspace", () => {
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    if (!dbName.includes("test")) throw new Error(`refusing to reset database "${dbName}"`);
    db = createDb(url!);
    await sql`DROP SCHEMA public CASCADE`.execute(db);
    await sql`CREATE SCHEMA public`.execute(db);
    await runMigrations(db as never);
    await sql`INSERT INTO servers (id, workspace_id, project_id, name, source_type, transport)
              VALUES ('sa', 'a', 'p', 's', 'openapi', '{}'), ('sb', 'b', 'p', 's', 'openapi', '{}')`.execute(db);
    await sql`INSERT INTO invocation_traces
                (workspace_id, server_id, tool_name, client_request, backend_request, backend_response, client_response, latency_ms)
              VALUES ('a', 'sa', 't', '{}', '{}', '{}', '{}', 1), ('b', 'sb', 't', '{}', '{}', '{}', '{}', 1)`.execute(db);
  });
  afterAll(async () => {
    await db?.destroy();
  });

  it("filters traces", async () => {
    const repo = new TraceRepository(db as never);
    expect((await repo.list({ workspaceId: "a" })).map((t) => t.serverId)).toEqual(["sa"]);
    expect(await repo.list({ workspaceId: "a", serverId: "sb" })).toEqual([]);
    expect(await repo.list()).toHaveLength(2);
  });

  it("filters playground runs by the workspace of their server", async () => {
    const repo = new PlaygroundRepository(db as never);
    const run = (serverId: string) =>
      repo.record({ principalId: "u", serverId, toolName: "t", arguments: {}, response: {}, latencyMs: 1, status: "ok" });
    const [a, b] = [await run("sa"), await run("sb")];
    expect((await repo.list({ workspaceId: "a" })).map((r) => r.id)).toEqual([a.id]);
    expect(await repo.list({ workspaceId: "a", serverId: "sb" })).toEqual([]);
    expect(await repo.list()).toHaveLength(2);
    expect((await repo.get(a.id, "a"))?.id).toBe(a.id);
    expect(await repo.get(b.id, "a")).toBeNull();
    expect((await repo.get(b.id))?.id).toBe(b.id);
  });
});
