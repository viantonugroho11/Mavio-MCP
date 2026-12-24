import type { Kysely } from "kysely";
import { sql } from "kysely";
import type {
  ServerCapabilities,
  ServerDescriptor,
  ServerStatus,
  TransportDescriptor,
} from "@mavio/core";
import { NotFoundError } from "@mavio/core";
import type { Database } from "./schema.js";
import { ServerAccountRepository } from "./account-repo.js";

export { createDb } from "./db.js";
export type { Database } from "./schema.js";
export { RbacRepository, hashApiKey } from "./rbac-repo.js";
export type { Principal as StoredPrincipal, IssuedApiKey } from "./rbac-repo.js";
export { diffCapabilities, type CapabilityDiff, type ToolChange } from "./diff.js";
export { PlaygroundRepository, type PlaygroundRun } from "./playground-repo.js";
export {
  OidcProviderRepository,
  type OidcProvider,
  type OidcProviderInput,
} from "./oidc-repo.js";
export { RetentionRepository, type RetentionPolicy, type RetentionResult } from "./retention-repo.js";
export { PluginRepository, type PluginRecord } from "./plugin-repo.js";
export {
  ServerAccountRepository,
  AccountStateError,
  AccountLabelConflictError,
  type ServerAccount,
  type AccountPatch,
} from "./account-repo.js";
export { defaultAccountId } from "./account-ids.js";
export {
  AuditRepository,
  type AuditLogInput,
  type AuditLogRecord,
  type AuditLogFilter,
} from "./audit-repo.js";
export {
  EventRouteRepository,
  type EventRoute,
  type CreateEventRouteInput,
  type ListEventRouteFilter,
  type EventSourceType,
  type EventMatch,
  type WebhookMatch,
  type StreamMatch,
  type McpTarget,
  type EventAuth,
} from "./event-route-repo.js";
export {
  LocalUserRepository,
  type LocalUser,
  type CreateLocalUserInput,
} from "./local-user-repo.js";
export {
  SpaceRepository,
  type SpaceAppBundle,
  type SpaceAccessRequest,
  type SpaceVisibility,
  SpaceScopeError,
  validateRequestedScopes,
  effectiveAppScopes,
  hostedSpaceContext,
  canViewApp,
  hashSpaceSecret,
  SPACE_SECRET_PREFIX,
  SPACE_TOKEN_PREFIX,
  SPACE_CODE_PREFIX,
  SPACE_REFRESH_PREFIX,
  type SpaceApp,
  type SpaceAppType,
  type SpaceAppStatus,
  type SpaceAccessRequestStatus,
  type CreateSpaceAppInput,
  type SpaceGrant,
  type SpaceAppSecretInfo,
  type IssuedSpaceToken,
  type ResolvedSpaceToken,
} from "./space-repo.js";
export {
  TraceRepository,
  type TraceInput,
  type TraceRecord,
  type TraceFilter,
  type FailStage,
  type HopRecord,
  REDACTED,
} from "./trace-repo.js";

export interface RegisterInput extends Omit<ServerDescriptor, "version"> {
  version?: string;
  submittedBy?: string;
  autoApprove?: boolean;
}

export class Registry {
  readonly accounts: ServerAccountRepository;

  constructor(private readonly db: Kysely<Database>) {
    this.accounts = new ServerAccountRepository(db);
  }

  async register(input: RegisterInput): Promise<ServerDescriptor> {
    const approvalStatus = input.autoApprove ? "approved" : "pending";
    const row = await this.db
      .insertInto("servers")
      .values({
        id: input.id,
        workspace_id: input.workspaceId,
        project_id: input.projectId,
        name: input.name,
        source_type: input.sourceType,
        transport: JSON.stringify(input.transport),
        version: input.version ?? null,
        metadata: JSON.stringify(input.metadata ?? {}),
        tags: input.tags ?? [],
        status: "unknown",
        approval_status: approvalStatus,
        submitted_by: input.submittedBy ?? null,
        approved_by: input.autoApprove ? (input.submittedBy ?? null) : null,
        approved_at: input.autoApprove ? new Date() : null,
        rejection_reason: null,
      })
      .onConflict((oc) =>
        oc.column("id").doUpdateSet({
          name: input.name,
          transport: JSON.stringify(input.transport),
          tags: input.tags ?? [],
          metadata: JSON.stringify(input.metadata ?? {}),
          approval_status: "pending",
          submitted_by: input.submittedBy ?? null,
          approved_by: null,
          approved_at: null,
          rejection_reason: null,
          updated_at: sql`now()`,
        }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    await this.accounts.ensureDefault(row.id);
    return this.toDescriptor(row);
  }

  async updateSpec(
    id: string,
    patch: { name?: string; transport?: unknown; version?: string | null; metadata?: Record<string, unknown> },
  ): Promise<ServerDescriptor> {
    const set: Record<string, unknown> = { updated_at: sql`now()` };
    if (patch.name !== undefined) set.name = patch.name;
    if (patch.transport !== undefined) set.transport = JSON.stringify(patch.transport);
    if (patch.version !== undefined) set.version = patch.version;
    if (patch.metadata !== undefined) set.metadata = JSON.stringify(patch.metadata);
    const row = await this.db
      .updateTable("servers")
      .set(set)
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new NotFoundError(`server ${id}`);
    return this.toDescriptor(row);
  }

  async approve(id: string, approverId: string): Promise<ServerDescriptor> {
    const row = await this.db
      .updateTable("servers")
      .set({
        approval_status: "approved",
        approved_by: approverId,
        approved_at: new Date(),
        rejection_reason: null,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new NotFoundError(`server ${id}`);
    return this.toDescriptor(row);
  }

  async reject(id: string, approverId: string, reason: string): Promise<ServerDescriptor> {
    const row = await this.db
      .updateTable("servers")
      .set({
        approval_status: "rejected",
        approved_by: approverId,
        approved_at: new Date(),
        rejection_reason: reason,
        updated_at: sql`now()`,
      })
      .where("id", "=", id)
      .returningAll()
      .executeTakeFirst();
    if (!row) throw new NotFoundError(`server ${id}`);
    return this.toDescriptor(row);
  }

  async unregister(id: string): Promise<void> {
    const result = await this.db.deleteFrom("servers").where("id", "=", id).executeTakeFirst();
    if (result.numDeletedRows === 0n) throw new NotFoundError(`server ${id}`);
  }

  async get(id: string): Promise<ServerDescriptor> {
    const row = await this.db.selectFrom("servers").selectAll().where("id", "=", id).executeTakeFirst();
    if (!row) throw new NotFoundError(`server ${id}`);
    return this.toDescriptor(row);
  }

  async list(
    filter: { workspaceId?: string; projectId?: string; approvalStatus?: "pending" | "approved" | "rejected" | "any" } = {},
  ): Promise<ServerDescriptor[]> {
    let q = this.db.selectFrom("servers").selectAll();
    if (filter.workspaceId) q = q.where("workspace_id", "=", filter.workspaceId);
    if (filter.projectId) q = q.where("project_id", "=", filter.projectId);
    const status = filter.approvalStatus ?? "approved";
    if (status !== "any") q = q.where("approval_status", "=", status);
    const rows = await q.orderBy("id", "asc").execute();
    return rows.map((r) => this.toDescriptor(r));
  }

  async updateStatus(id: string, status: ServerStatus): Promise<void> {
    await this.db
      .updateTable("servers")
      .set({ status, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();
  }

  async snapshotCapabilities(
    serverId: string,
    version: string,
    capabilities: ServerCapabilities,
  ): Promise<void> {
    await this.db
      .insertInto("capability_snapshots")
      .values({
        server_id: serverId,
        version,
        capabilities: JSON.stringify(capabilities),
      })
      .execute();
  }

  async latestCapabilities(serverId: string): Promise<ServerCapabilities | null> {
    const row = await this.db
      .selectFrom("capability_snapshots")
      .selectAll()
      .where("server_id", "=", serverId)
      .orderBy("taken_at", "desc")
      .limit(1)
      .executeTakeFirst();
    return row ? (row.capabilities as ServerCapabilities) : null;
  }

  async listSnapshots(
    serverId: string,
    limit = 25,
  ): Promise<Array<{ id: string; version: string; takenAt: Date; capabilities: ServerCapabilities }>> {
    const rows = await this.db
      .selectFrom("capability_snapshots")
      .selectAll()
      .where("server_id", "=", serverId)
      .orderBy("taken_at", "desc")
      .limit(limit)
      .execute();
    return rows.map((r) => ({
      id: r.id,
      version: r.version,
      takenAt: r.taken_at,
      capabilities: r.capabilities as ServerCapabilities,
    }));
  }

  async getSnapshot(id: string): Promise<{ serverId: string; version: string; capabilities: ServerCapabilities } | null> {
    const row = await this.db
      .selectFrom("capability_snapshots")
      .selectAll()
      .where("id", "=", id)
      .executeTakeFirst();
    return row ? { serverId: row.server_id, version: row.version, capabilities: row.capabilities as ServerCapabilities } : null;
  }

  private toDescriptor(row: {
    id: string;
    workspace_id: string;
    project_id: string;
    name: string;
    source_type: string;
    transport: unknown;
    version: string | null;
    metadata: unknown;
    tags: string[];
    status?: string;
    updated_at?: Date;
    approval_status?: string;
    submitted_by?: string | null;
    approved_by?: string | null;
    approved_at?: Date | null;
    rejection_reason?: string | null;
  }): ServerDescriptor {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      projectId: row.project_id,
      name: row.name,
      sourceType: row.source_type as ServerDescriptor["sourceType"],
      transport: row.transport as TransportDescriptor,
      version: row.version ?? undefined,
      metadata: (row.metadata as Record<string, unknown>) ?? {},
      tags: row.tags,
      status: (row.status as ServerDescriptor["status"]) ?? "unknown",
      lastCheckedAt: row.updated_at?.toISOString(),
      approvalStatus: (row.approval_status as ServerDescriptor["approvalStatus"]) ?? "pending",
      submittedBy: row.submitted_by ?? undefined,
      approvedBy: row.approved_by ?? undefined,
      approvedAt: row.approved_at?.toISOString(),
      rejectionReason: row.rejection_reason ?? undefined,
    };
  }
}
export { runMigrations } from "./migrations.js";
