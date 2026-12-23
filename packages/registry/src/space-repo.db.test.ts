import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createDb } from "./db.js";
import { runMigrations } from "./migrations.js";
import { SpaceRepository } from "./space-repo.js";

/**
 * Database tests for the ADR-034 Space SQL. They run only when TEST_POSTGRES_URL
 * is set, and they refuse any database whose name does not contain "test",
 * because they drop and recreate the public schema.
 *
 *   TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/workbench_test npx vitest run
 */
const url = process.env.TEST_POSTGRES_URL;
const dbName = url ? new URL(url).pathname.replace(/^\//, "") : "";

describe.skipIf(!url)("Space SQL (ADR-034) against Postgres", () => {
  let db: ReturnType<typeof createDb>;
  let repo: SpaceRepository;
  const workspaceId = "ws-test";
  const owner = "owner-1";
  const viewer = "viewer-1";

  beforeAll(async () => {
    if (!dbName.includes("test")) throw new Error(`refusing to reset database "${dbName}"`);
    db = createDb(url!);
    await sql`DROP SCHEMA public CASCADE`.execute(db);
    await sql`CREATE SCHEMA public`.execute(db);
    await runMigrations(db as never);
    repo = new SpaceRepository(db as never);
  });

  afterAll(async () => {
    await db?.destroy();
  });

  async function newApp(name: string) {
    return repo.createApp({
      name,
      type: "confidential",
      redirectUris: [],
      allowedScopes: [],
      workspaceId,
      ownerPrincipalId: owner,
      requireApproval: false,
    });
  }

  it("creates a bundle version per upload and switches the active one atomically", async () => {
    const app = await newApp("bundles");
    const v1 = await repo.createBundleVersion({ appId: app.id, sha256: "a", fileCount: 1, totalBytes: 10 });
    const v2 = await repo.createBundleVersion({ appId: app.id, sha256: "b", fileCount: 2, totalBytes: 20 });
    expect([v1.version, v2.version]).toEqual([1, 2]);
    expect(await repo.activeBundle(app.id)).toBeNull();

    await repo.activateBundle(app.id, 1);
    await repo.activateBundle(app.id, 2);
    const active = await repo.activeBundle(app.id);
    expect(active?.version).toBe(2);

    // Only one active version per app: the partial unique index enforces it.
    const rows = await db
      .selectFrom("space_app_bundles")
      .select("version")
      .where("app_id", "=", app.id)
      .where("active", "=", true)
      .execute();
    expect(rows).toHaveLength(1);
  });

  it("withholds effect:destructive until approval, and again once it is withdrawn", async () => {
    const app = await repo.createApp({
      name: "destructive", type: "confidential", allowedScopes: ["server:x", "effect:destructive"], workspaceId, ownerPrincipalId: owner, requireApproval: false,
    });
    const { token } = await repo.issueAppToken(app.id, 60);
    const maxEffect = async () => (await repo.resolveToken(token))?.space.maxEffect;
    expect(await maxEffect()).toBe("write");
    await repo.setRequiresApproval(app.id, false);
    expect(await maxEffect()).toBe("destructive");
    await repo.setRequiresApproval(app.id, true);
    expect(await maxEffect()).toBe("write");
  });

  it("refuses to activate a version that does not exist", async () => {
    const app = await newApp("missing-version");
    await expect(repo.activateBundle(app.id, 9)).rejects.toThrow(/not found|bundle 9/);
  });

  it("upserts tool approval modes", async () => {
    const app = await newApp("approvals");
    await repo.setToolApproval(app.id, "github.delete_repo", "ask");
    await repo.setToolApproval(app.id, "github.delete_repo", "auto");
    expect(await repo.listToolApprovals(app.id)).toEqual({ "github.delete_repo": "auto" });
  });

  it("stores shares lowercased and removes them", async () => {
    const app = await newApp("shares");
    await repo.addShare(app.id, "  Ana@Example.com ");
    await repo.addShare(app.id, "ana@example.com"); // duplicate is a no-op
    expect(await repo.listShares(app.id)).toEqual(["ana@example.com"]);
    await repo.removeShare(app.id, "ana@example.com");
    expect(await repo.listShares(app.id)).toEqual([]);
  });

  it("creates access requests idempotently while one is pending", async () => {
    const app = await newApp("requests");
    const first = await repo.createAccessRequest({ appId: app.id, principalId: viewer, email: "v@example.com" });
    const again = await repo.createAccessRequest({ appId: app.id, principalId: viewer, email: "v@example.com" });
    expect(again.id).toBe(first.id);
    expect(first.status).toBe("pending");
  });

  it("approving a request on a users-visibility Space adds the requester to shares", async () => {
    const app = await newApp("approve-users");
    await repo.setVisibility(app.id, "users");
    const req = await repo.createAccessRequest({ appId: app.id, principalId: viewer, email: "v@example.com" });
    await repo.decideAccessRequest({ requestId: req.id, approverId: "approver-1", approve: true });
    expect(await repo.listShares(app.id)).toContain("v@example.com");
  });

  it("refuses a second decision on the same request", async () => {
    const app = await newApp("decide-twice");
    const req = await repo.createAccessRequest({ appId: app.id, principalId: viewer, email: "v@example.com" });
    await repo.decideAccessRequest({ requestId: req.id, approverId: "approver-1", approve: false });
    await expect(
      repo.decideAccessRequest({ requestId: req.id, approverId: "approver-1", approve: true }),
    ).rejects.toThrow(/already decided/);
  });

  it("persists visibility and delegation flags", async () => {
    const app = await newApp("flags");
    await repo.setVisibility(app.id, "org");
    await repo.setDelegated(app.id, true);
    const fresh = await repo.getApp(app.id);
    expect(fresh.visibility).toBe("org");
    expect(fresh.delegated).toBe(true);
  });
});

