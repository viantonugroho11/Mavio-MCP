import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { sql } from "kysely";
import type { Kysely } from "kysely";
import { NotFoundError } from "@mavio/core";
import { isValidSpaceScope, maxEffectFromScopes, type SpaceContext, type SpaceEffect } from "@mavio/rbac";
import type { Database } from "./schema.js";

/**
 * ADR-030 Mavio Space persistence: apps, app secrets, user grants and opaque
 * access tokens. Secrets and tokens are SHA-256 hashed at rest and shown once.
 */

export type SpaceAppType = "confidential" | "public";
export type SpaceAppStatus = "active" | "suspended";
export type SpaceVisibility = "private" | "org" | "users";
export type SpaceAccessRequestStatus = "pending" | "approved" | "rejected";

export interface SpaceApp {
  id: string;
  workspaceId: string;
  name: string;
  ownerPrincipalId: string;
  servicePrincipalId: string;
  type: SpaceAppType;
  redirectUris: string[];
  allowedScopes: string[];
  status: SpaceAppStatus;
  requiresApproval: boolean;
  visibility: SpaceVisibility;
  delegated: boolean;
  createdAt: Date;
}

/** ADR-034 slice 5: a viewer's request for access to a Space app. */
export interface SpaceAccessRequest {
  id: string;
  appId: string;
  requesterPrincipalId: string;
  requesterEmail: string;
  status: SpaceAccessRequestStatus;
  decidedBy: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new SpaceScopeError(`invalid email: ${raw}`);
  return email;
}

/**
 * ADR-034 slice 5 visibility rules. Owner always sees; other workspaces never;
 * `org` any same-workspace viewer; `users` only emails on the share list;
 * `private` owner only. Pure so it can be unit tested without a database.
 */
export function canViewApp(
  app: { visibility: SpaceVisibility; ownerPrincipalId: string; workspaceId: string },
  viewer: { id: string; workspaceId: string; email?: string },
  shares: string[],
): boolean {
  if (viewer.id === app.ownerPrincipalId) return true;
  if (viewer.workspaceId !== app.workspaceId) return false;
  switch (app.visibility) {
    case "org":
      return true;
    case "users": {
      const email = viewer.email?.trim().toLowerCase();
      if (!email) return false;
      return shares.some((s) => s.trim().toLowerCase() === email);
    }
    default:
      return false;
  }
}

export interface CreateSpaceAppInput {
  workspaceId: string;
  name: string;
  ownerPrincipalId: string;
  type: SpaceAppType;
  redirectUris?: string[];
  allowedScopes: string[];
  /** Workspace policy `space.requireAppApproval`; true creates the app suspended. */
  requireApproval?: boolean;
}

export interface SpaceGrant {
  id: string;
  appId: string;
  principalId: string;
  scopes: string[];
  grantedAt: Date;
  revokedAt: Date | null;
}

export interface SpaceAppSecretInfo {
  id: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

export interface IssuedSpaceToken {
  token: string;
  expiresAt: Date;
}

/** What a valid Space access token resolves to. */
export interface ResolvedSpaceToken {
  principalId: string;
  workspaceId: string;
  principalType: "user" | "service";
  space: SpaceContext;
}

export const SPACE_SECRET_PREFIX = "mss_";
export const SPACE_TOKEN_PREFIX = "mst_";
export const SPACE_CODE_PREFIX = "msc_";
export const SPACE_REFRESH_PREFIX = "msr_";
const MAX_ACTIVE_SECRETS = 2;

export function hashSpaceSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function newOpaque(prefix: string): string {
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

/** ADR-034: one uploaded static bundle version. */
export interface SpaceAppBundle {
  id: string;
  appId: string;
  version: number;
  sha256: string;
  fileCount: number;
  totalBytes: number;
  active: boolean;
  createdAt: Date;
}

function toBundle(row: {
  id: string;
  app_id: string;
  version: number;
  sha256: string;
  file_count: number;
  total_bytes: string | number | bigint;
  active: boolean;
  created_at: Date;
}): SpaceAppBundle {
  return {
    id: row.id,
    appId: row.app_id,
    version: row.version,
    sha256: row.sha256,
    fileCount: row.file_count,
    totalBytes: Number(row.total_bytes),
    active: row.active,
    createdAt: row.created_at,
  };
}

export class SpaceScopeError extends Error {}

/**
 * Validates requested scopes against syntax and an allow-list. `destructive`
 * is only grantable when the app was cleared of approval (ADR-021).
 */
export function validateRequestedScopes(
  requested: string[],
  allowed: string[],
  requiresApproval: boolean,
): string[] {
  const out = new Set<string>();
  for (const s of requested) {
    if (!isValidSpaceScope(s)) throw new SpaceScopeError(`invalid scope: ${s}`);
    if (!allowed.includes(s)) throw new SpaceScopeError(`scope not allowed for app: ${s}`);
    if (s === "effect:destructive" && requiresApproval) {
      throw new SpaceScopeError("effect:destructive requires admin approval of the app");
    }
    out.add(s);
  }
  return [...out];
}

/** An app that still needs admin approval never holds `effect:destructive` (ADR-021, ADR-030). */
export function effectiveAppScopes(scopes: string[], requiresApproval: boolean): string[] {
  return requiresApproval ? scopes.filter((s) => s !== "effect:destructive") : scopes;
}

/** Limits a hosted Space's calls to what the app was approved for, whoever the call runs as (ADR-034). */
export function hostedSpaceContext(app: SpaceApp): SpaceContext {
  const scopes = effectiveAppScopes(app.allowedScopes, app.requiresApproval);
  return { appId: app.id, grantId: null, scopes, maxEffect: maxEffectFromScopes(scopes, "write"), appActive: app.status === "active" };
}

export class SpaceRepository {
  constructor(private readonly db: Kysely<Database>) {}

  async createApp(input: CreateSpaceAppInput): Promise<SpaceApp> {
    for (const s of input.allowedScopes) {
      if (!isValidSpaceScope(s)) throw new SpaceScopeError(`invalid scope: ${s}`);
    }
    for (const uri of input.redirectUris ?? []) {
      if (uri.includes("*")) throw new SpaceScopeError("redirect URIs must not contain wildcards");
    }
    const servicePrincipalId = `space-app:${randomUUID()}`;
    return this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto("principals")
        .values({
          id: servicePrincipalId,
          type: "service",
          display_name: `space app: ${input.name}`,
          workspace_id: input.workspaceId,
          api_key_hash: null,
        })
        .execute();
      const row = await trx
        .insertInto("space_apps")
        .values({
          workspace_id: input.workspaceId,
          name: input.name,
          owner_principal_id: input.ownerPrincipalId,
          service_principal_id: servicePrincipalId,
          type: input.type,
          redirect_uris: input.redirectUris ?? [],
          allowed_scopes: input.allowedScopes,
          status: input.requireApproval === false ? "active" : "suspended",
          requires_approval: true,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.toApp(row);
    });
  }

  async getApp(id: string): Promise<SpaceApp> {
    const row = await this.db.selectFrom("space_apps").selectAll().where("id", "=", id).executeTakeFirst();
    if (!row) throw new NotFoundError(`space app ${id}`);
    return this.toApp(row);
  }

  async listApps(workspaceId: string): Promise<SpaceApp[]> {
    const rows = await this.db
      .selectFrom("space_apps")
      .selectAll()
      .where("workspace_id", "=", workspaceId)
      .orderBy("created_at", "asc")
      .execute();
    return rows.map((r) => this.toApp(r));
  }

  async setStatus(id: string, status: SpaceAppStatus): Promise<void> {
    const r = await this.db
      .updateTable("space_apps")
      .set({ status, updated_at: sql`now()` })
      .where("id", "=", id)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) throw new NotFoundError(`space app ${id}`);
  }

  /** ADR-034: records a new bundle version (inactive until activated). */
  async createBundleVersion(input: {
    appId: string;
    sha256: string;
    fileCount: number;
    totalBytes: number;
  }): Promise<SpaceAppBundle> {
    return this.db.transaction().execute(async (trx) => {
      const next = await trx
        .selectFrom("space_app_bundles")
        .select(sql<number>`coalesce(max(version), 0) + 1`.as("v"))
        .where("app_id", "=", input.appId)
        .executeTakeFirstOrThrow();
      const row = await trx
        .insertInto("space_app_bundles")
        .values({
          app_id: input.appId,
          version: Number(next.v),
          sha256: input.sha256,
          file_count: input.fileCount,
          total_bytes: input.totalBytes,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toBundle(row);
    });
  }

  /** ADR-034: switches the active version in one transaction. */
  async activateBundle(appId: string, version: number): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable("space_app_bundles")
        .set({ active: false })
        .where("app_id", "=", appId)
        .where("active", "=", true)
        .execute();
      const r = await trx
        .updateTable("space_app_bundles")
        .set({ active: true })
        .where("app_id", "=", appId)
        .where("version", "=", version)
        .executeTakeFirst();
      if (r.numUpdatedRows === 0n) throw new NotFoundError(`bundle ${version} of app ${appId}`);
    });
  }

  async setVisibility(appId: string, visibility: SpaceVisibility): Promise<void> {
    const r = await this.db
      .updateTable("space_apps")
      .set({ visibility, updated_at: sql`now()` })
      .where("id", "=", appId)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) throw new NotFoundError(`space app ${appId}`);
  }

  async setDelegated(appId: string, delegated: boolean): Promise<void> {
    const r = await this.db
      .updateTable("space_apps")
      .set({ delegated, updated_at: sql`now()` })
      .where("id", "=", appId)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) throw new NotFoundError(`space app ${appId}`);
  }

  async addShare(appId: string, email: string): Promise<void> {
    const normalized = normalizeEmail(email);
    await this.db
      .insertInto("space_shares")
      .values({ app_id: appId, email: normalized })
      .onConflict((oc) => oc.columns(["app_id", "email"]).doNothing())
      .execute();
  }

  async removeShare(appId: string, email: string): Promise<void> {
    await this.db
      .deleteFrom("space_shares")
      .where("app_id", "=", appId)
      .where("email", "=", normalizeEmail(email))
      .execute();
  }

  async listShares(appId: string): Promise<string[]> {
    const rows = await this.db
      .selectFrom("space_shares")
      .select("email")
      .where("app_id", "=", appId)
      .orderBy("created_at", "asc")
      .execute();
    return rows.map((r) => r.email);
  }

  /** Idempotent: returns the existing pending request for the same app + principal. */
  async createAccessRequest(input: {
    appId: string;
    principalId: string;
    email: string;
  }): Promise<SpaceAccessRequest> {
    const email = normalizeEmail(input.email);
    const existing = await this.db
      .selectFrom("space_access_requests")
      .selectAll()
      .where("app_id", "=", input.appId)
      .where("requester_principal_id", "=", input.principalId)
      .where("status", "=", "pending")
      .executeTakeFirst();
    if (existing) return this.toAccessRequest(existing);
    const row = await this.db
      .insertInto("space_access_requests")
      .values({ app_id: input.appId, requester_principal_id: input.principalId, requester_email: email })
      .onConflict((oc) =>
        oc
          .columns(["app_id", "requester_principal_id"])
          .where("status", "=", "pending")
          .doNothing(),
      )
      .returningAll()
      .executeTakeFirst();
    if (row) return this.toAccessRequest(row);
    // Lost a race with a concurrent insert; return the winner.
    const winner = await this.db
      .selectFrom("space_access_requests")
      .selectAll()
      .where("app_id", "=", input.appId)
      .where("requester_principal_id", "=", input.principalId)
      .where("status", "=", "pending")
      .executeTakeFirstOrThrow();
    return this.toAccessRequest(winner);
  }

  async listAccessRequests(appId: string, status?: SpaceAccessRequestStatus): Promise<SpaceAccessRequest[]> {
    let q = this.db.selectFrom("space_access_requests").selectAll().where("app_id", "=", appId);
    if (status) q = q.where("status", "=", status);
    const rows = await q.orderBy("created_at", "asc").execute();
    return rows.map((r) => this.toAccessRequest(r));
  }

  /**
   * Decides a pending request in one transaction. Approving an app with
   * `users` visibility also adds the requester to the share list.
   */
  async decideAccessRequest(input: {
    requestId: string;
    approverId: string;
    approve: boolean;
  }): Promise<SpaceAccessRequest> {
    return this.db.transaction().execute(async (trx) => {
      const req = await trx
        .selectFrom("space_access_requests")
        .selectAll()
        .where("id", "=", input.requestId)
        .forUpdate()
        .executeTakeFirst();
      if (!req) throw new NotFoundError(`access request ${input.requestId}`);
      if (req.status !== "pending") throw new SpaceScopeError("already decided");

      const row = await trx
        .updateTable("space_access_requests")
        .set({
          status: input.approve ? "approved" : "rejected",
          decided_by: input.approverId,
          decided_at: sql`now()`,
        })
        .where("id", "=", input.requestId)
        .returningAll()
        .executeTakeFirstOrThrow();

      if (input.approve) {
        const app = await trx
          .selectFrom("space_apps")
          .select("visibility")
          .where("id", "=", req.app_id)
          .executeTakeFirstOrThrow();
        if (app.visibility === "users") {
          await trx
            .insertInto("space_shares")
            .values({ app_id: req.app_id, email: req.requester_email.toLowerCase() })
            .onConflict((oc) => oc.columns(["app_id", "email"]).doNothing())
            .execute();
        }
      }
      return this.toAccessRequest(row);
    });
  }

  /** ADR-034: stores the approval mode of one tool for a hosted Space. */
  async setToolApproval(appId: string, tool: string, mode: "auto" | "ask"): Promise<void> {
    await this.db
      .insertInto("space_tool_approvals")
      .values({ app_id: appId, tool, mode })
      .onConflict((oc) => oc.columns(["app_id", "tool"]).doUpdateSet({ mode, updated_at: sql`now()` }))
      .execute();
  }

  async listToolApprovals(appId: string): Promise<Record<string, "auto" | "ask">> {
    const rows = await this.db
      .selectFrom("space_tool_approvals")
      .select(["tool", "mode"])
      .where("app_id", "=", appId)
      .execute();
    const out: Record<string, "auto" | "ask"> = {};
    for (const r of rows) out[r.tool] = r.mode as "auto" | "ask";
    return out;
  }

  async activeBundle(appId: string): Promise<SpaceAppBundle | null> {
    const row = await this.db
      .selectFrom("space_app_bundles")
      .selectAll()
      .where("app_id", "=", appId)
      .where("active", "=", true)
      .executeTakeFirst();
    return row ? toBundle(row) : null;
  }

  /** Admin-only (ADR-021): clears the app to receive `effect:destructive`. */
  async setRequiresApproval(id: string, requiresApproval: boolean): Promise<void> {
    await this.db
      .updateTable("space_apps")
      .set({ requires_approval: requiresApproval, updated_at: sql`now()` })
      .where("id", "=", id)
      .execute();
  }

  /** Issues a client secret. Returns plaintext once. Keeps at most 2 active. */
  async issueSecret(appId: string): Promise<string> {
    const app = await this.getApp(appId);
    if (app.type !== "confidential") throw new SpaceScopeError("public apps have no client secret");
    const active = await this.db
      .selectFrom("space_app_secrets")
      .select(({ fn }) => fn.count<string>("id").as("n"))
      .where("app_id", "=", appId)
      .where("revoked_at", "is", null)
      .executeTakeFirstOrThrow();
    if (Number(active.n) >= MAX_ACTIVE_SECRETS) {
      throw new SpaceScopeError(`app already has ${MAX_ACTIVE_SECRETS} active secrets; revoke one first`);
    }
    const secret = newOpaque(SPACE_SECRET_PREFIX);
    await this.db.insertInto("space_app_secrets").values({ app_id: appId, secret_hash: hashSpaceSecret(secret) }).execute();
    return secret;
  }

  async revokeSecret(appId: string, secretId: string): Promise<void> {
    await this.db
      .updateTable("space_app_secrets")
      .set({ revoked_at: sql`now()` })
      .where("id", "=", secretId)
      .where("app_id", "=", appId)
      .execute();
  }

  /** Secret metadata only; the hash never leaves the repository. */
  async listSecrets(appId: string): Promise<SpaceAppSecretInfo[]> {
    const rows = await this.db
      .selectFrom("space_app_secrets")
      .select(["id", "created_at", "last_used_at"])
      .where("app_id", "=", appId)
      .where("revoked_at", "is", null)
      .orderBy("created_at", "asc")
      .execute();
    return rows.map((r) => ({ id: r.id, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
  }

  async getGrant(id: string): Promise<SpaceGrant | null> {
    const row = await this.db.selectFrom("space_grants").selectAll().where("id", "=", id).executeTakeFirst();
    return row ? this.toGrant(row) : null;
  }

  async verifySecret(appId: string, secret: string): Promise<boolean> {
    const rows = await this.db
      .selectFrom("space_app_secrets")
      .select(["id", "secret_hash"])
      .where("app_id", "=", appId)
      .where("revoked_at", "is", null)
      .execute();
    const want = Buffer.from(hashSpaceSecret(secret), "hex");
    for (const r of rows) {
      const have = Buffer.from(r.secret_hash, "hex");
      if (have.length === want.length && timingSafeEqual(have, want)) {
        await this.db.updateTable("space_app_secrets").set({ last_used_at: sql`now()` }).where("id", "=", r.id).execute();
        return true;
      }
    }
    return false;
  }

  /** Records (or replaces) the user's consent for an app. */
  async grant(appId: string, principalId: string, requestedScopes: string[]): Promise<SpaceGrant> {
    const app = await this.getApp(appId);
    const scopes = validateRequestedScopes(requestedScopes, app.allowedScopes, app.requiresApproval);
    return this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable("space_grants")
        .set({ revoked_at: sql`now()` })
        .where("app_id", "=", appId)
        .where("principal_id", "=", principalId)
        .where("revoked_at", "is", null)
        .execute();
      const row = await trx
        .insertInto("space_grants")
        .values({ app_id: appId, principal_id: principalId, scopes })
        .returningAll()
        .executeTakeFirstOrThrow();
      return this.toGrant(row);
    });
  }

  async listGrantsForPrincipal(principalId: string): Promise<SpaceGrant[]> {
    const rows = await this.db
      .selectFrom("space_grants")
      .selectAll()
      .where("principal_id", "=", principalId)
      .where("revoked_at", "is", null)
      .execute();
    return rows.map((r) => this.toGrant(r));
  }

  async listGrantsForApp(appId: string): Promise<SpaceGrant[]> {
    const rows = await this.db
      .selectFrom("space_grants")
      .selectAll()
      .where("app_id", "=", appId)
      .where("revoked_at", "is", null)
      .execute();
    return rows.map((r) => this.toGrant(r));
  }

  /** Revoking a grant also revokes every token issued under it. */
  async revokeGrant(grantId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable("space_grants").set({ revoked_at: sql`now()` }).where("id", "=", grantId).execute();
      await trx
        .updateTable("space_tokens")
        .set({ revoked_at: sql`now()` })
        .where("grant_id", "=", grantId)
        .where("revoked_at", "is", null)
        .execute();
      await trx
        .updateTable("space_refresh_tokens")
        .set({ revoked_at: sql`now()` })
        .where("grant_id", "=", grantId)
        .where("revoked_at", "is", null)
        .execute();
    });
  }

  /** User-delegated access token under an active grant. */
  async issueUserToken(grantId: string, ttlSeconds: number): Promise<IssuedSpaceToken> {
    const grant = await this.db
      .selectFrom("space_grants")
      .selectAll()
      .where("id", "=", grantId)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (!grant) throw new NotFoundError(`space grant ${grantId}`);
    return this.insertToken(grant.app_id, grant.id, grant.principal_id, ttlSeconds);
  }

  /** App-only token (client credentials): acts as the app's service principal. */
  async issueAppToken(appId: string, ttlSeconds: number): Promise<IssuedSpaceToken> {
    const app = await this.getApp(appId);
    return this.insertToken(app.id, null, app.servicePrincipalId, ttlSeconds);
  }

  async revokeToken(token: string): Promise<void> {
    await this.db
      .updateTable("space_tokens")
      .set({ revoked_at: sql`now()` })
      .where("token_hash", "=", hashSpaceSecret(token))
      .execute();
  }

  /**
   * Resolves a bearer token to principal + Space context, or null when the
   * token is unknown, expired, revoked, or its grant was revoked.
   */
  async resolveToken(token: string, defaultMaxEffect: SpaceEffect = "write"): Promise<ResolvedSpaceToken | null> {
    if (!token.startsWith(SPACE_TOKEN_PREFIX)) return null;
    const row = await this.db
      .selectFrom("space_tokens as t")
      .innerJoin("space_apps as a", "a.id", "t.app_id")
      .innerJoin("principals as p", "p.id", "t.principal_id")
      .leftJoin("space_grants as g", "g.id", "t.grant_id")
      .select([
        "t.principal_id",
        "t.grant_id",
        "t.expires_at",
        "a.id as app_id",
        "a.status as app_status",
        "a.allowed_scopes",
        "a.requires_approval",
        "p.type as principal_type",
        "p.workspace_id",
        "g.scopes as grant_scopes",
        "g.revoked_at as grant_revoked_at",
      ])
      .where("t.token_hash", "=", hashSpaceSecret(token))
      .where("t.revoked_at", "is", null)
      .executeTakeFirst();
    if (!row) return null;
    if (row.expires_at.getTime() <= Date.now()) return null;
    if (row.grant_id && (row.grant_revoked_at || !row.grant_scopes)) return null;

    // App-only tokens are bounded by the app's allow-list; user tokens by the grant.
    // Clearance is read on every call, so withdrawing it reaches tokens already issued.
    const scopes = effectiveAppScopes(row.grant_id ? (row.grant_scopes ?? []) : row.allowed_scopes, row.requires_approval);
    return {
      principalId: row.principal_id,
      workspaceId: row.workspace_id,
      principalType: row.principal_type as "user" | "service",
      space: {
        appId: row.app_id,
        grantId: row.grant_id,
        scopes,
        maxEffect: maxEffectFromScopes(scopes, defaultMaxEffect === "destructive" ? "write" : defaultMaxEffect),
        appActive: row.app_status === "active",
      },
    };
  }

  /** Single-use authorization code bound to a grant, redirect URI and PKCE challenge. */
  async createAuthCode(input: {
    grantId: string;
    redirectUri: string;
    codeChallenge: string;
    ttlSeconds: number;
  }): Promise<string> {
    const code = newOpaque(SPACE_CODE_PREFIX);
    await this.db
      .insertInto("space_auth_codes")
      .values({
        code_hash: hashSpaceSecret(code),
        grant_id: input.grantId,
        redirect_uri: input.redirectUri,
        code_challenge: input.codeChallenge,
        expires_at: new Date(Date.now() + input.ttlSeconds * 1000),
      })
      .execute();
    return code;
  }

  /**
   * Marks the code used and returns it, atomically. A second redemption, an
   * expired code, or a revoked grant returns null. On reuse every token of the
   * grant is revoked (RFC 6749 §4.1.2).
   */
  async consumeAuthCode(
    code: string,
  ): Promise<{ grantId: string; appId: string; redirectUri: string; codeChallenge: string; scopes: string[] } | null> {
    const hash = hashSpaceSecret(code);
    const row = await this.db
      .updateTable("space_auth_codes")
      .set({ used_at: sql`now()` })
      .where("code_hash", "=", hash)
      .where("used_at", "is", null)
      .returning(["grant_id", "redirect_uri", "code_challenge", "expires_at"])
      .executeTakeFirst();
    if (!row) {
      const reused = await this.db
        .selectFrom("space_auth_codes")
        .select("grant_id")
        .where("code_hash", "=", hash)
        .executeTakeFirst();
      if (reused) await this.revokeTokensForGrant(reused.grant_id);
      return null;
    }
    if (row.expires_at.getTime() <= Date.now()) return null;
    const grant = await this.db
      .selectFrom("space_grants")
      .select(["app_id", "scopes"])
      .where("id", "=", row.grant_id)
      .where("revoked_at", "is", null)
      .executeTakeFirst();
    if (!grant) return null;
    return {
      grantId: row.grant_id,
      appId: grant.app_id,
      redirectUri: row.redirect_uri,
      codeChallenge: row.code_challenge,
      scopes: grant.scopes,
    };
  }

  async issueRefreshToken(grantId: string, ttlSeconds: number): Promise<string> {
    const token = newOpaque(SPACE_REFRESH_PREFIX);
    await this.db
      .insertInto("space_refresh_tokens")
      .values({
        token_hash: hashSpaceSecret(token),
        grant_id: grantId,
        expires_at: new Date(Date.now() + ttlSeconds * 1000),
      })
      .execute();
    return token;
  }

  /**
   * Rotates a refresh token. Presenting an already-rotated token is treated as
   * theft: every access and refresh token of the grant is revoked.
   */
  async rotateRefreshToken(
    token: string,
    appId: string,
  ): Promise<{ grantId: string } | { reuse: true } | null> {
    const hash = hashSpaceSecret(token);
    const row = await this.db
      .selectFrom("space_refresh_tokens as r")
      .innerJoin("space_grants as g", "g.id", "r.grant_id")
      .select(["r.id", "r.grant_id", "r.expires_at", "r.revoked_at", "r.rotated_at", "g.app_id", "g.revoked_at as grant_revoked_at"])
      .where("r.token_hash", "=", hash)
      .executeTakeFirst();
    if (!row || row.app_id !== appId) return null;
    if (row.rotated_at) {
      await this.revokeTokensForGrant(row.grant_id);
      return { reuse: true };
    }
    if (row.revoked_at || row.grant_revoked_at || row.expires_at.getTime() <= Date.now()) return null;
    const claimed = await this.db
      .updateTable("space_refresh_tokens")
      .set({ rotated_at: sql`now()` })
      .where("id", "=", row.id)
      .where("rotated_at", "is", null)
      .executeTakeFirst();
    if (claimed.numUpdatedRows === 0n) {
      await this.revokeTokensForGrant(row.grant_id);
      return { reuse: true };
    }
    return { grantId: row.grant_id };
  }

  /** Revokes all access + refresh tokens of a grant; consent itself stays. */
  async revokeTokensForGrant(grantId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable("space_tokens")
        .set({ revoked_at: sql`now()` })
        .where("grant_id", "=", grantId)
        .where("revoked_at", "is", null)
        .execute();
      await trx
        .updateTable("space_refresh_tokens")
        .set({ revoked_at: sql`now()` })
        .where("grant_id", "=", grantId)
        .where("revoked_at", "is", null)
        .execute();
    });
  }

  /** RFC 7009: revoke an access or refresh token presented by its own app. */
  async revokeAnyToken(token: string, appId: string): Promise<void> {
    const hash = hashSpaceSecret(token);
    if (token.startsWith(SPACE_REFRESH_PREFIX)) {
      const row = await this.db
        .selectFrom("space_refresh_tokens as r")
        .innerJoin("space_grants as g", "g.id", "r.grant_id")
        .select(["r.grant_id", "g.app_id"])
        .where("r.token_hash", "=", hash)
        .executeTakeFirst();
      if (row && row.app_id === appId) await this.revokeTokensForGrant(row.grant_id);
      return;
    }
    await this.db
      .updateTable("space_tokens")
      .set({ revoked_at: sql`now()` })
      .where("token_hash", "=", hash)
      .where("app_id", "=", appId)
      .execute();
  }

  private async insertToken(
    appId: string,
    grantId: string | null,
    principalId: string,
    ttlSeconds: number,
  ): Promise<IssuedSpaceToken> {
    const token = newOpaque(SPACE_TOKEN_PREFIX);
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
    await this.db
      .insertInto("space_tokens")
      .values({
        token_hash: hashSpaceSecret(token),
        app_id: appId,
        grant_id: grantId,
        principal_id: principalId,
        expires_at: expiresAt,
      })
      .execute();
    return { token, expiresAt };
  }

  private toApp(row: {
    id: string;
    workspace_id: string;
    name: string;
    owner_principal_id: string;
    service_principal_id: string;
    type: string;
    redirect_uris: string[];
    allowed_scopes: string[];
    status: string;
    requires_approval: boolean;
    visibility: string;
    delegated: boolean;
    created_at: Date;
  }): SpaceApp {
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      name: row.name,
      ownerPrincipalId: row.owner_principal_id,
      servicePrincipalId: row.service_principal_id,
      type: row.type as SpaceAppType,
      redirectUris: row.redirect_uris,
      allowedScopes: row.allowed_scopes,
      status: row.status as SpaceAppStatus,
      requiresApproval: row.requires_approval,
      visibility: row.visibility as SpaceVisibility,
      delegated: row.delegated,
      createdAt: row.created_at,
    };
  }

  private toAccessRequest(row: {
    id: string;
    app_id: string;
    requester_principal_id: string;
    requester_email: string;
    status: string;
    decided_by: string | null;
    created_at: Date;
    decided_at: Date | null;
  }): SpaceAccessRequest {
    return {
      id: row.id,
      appId: row.app_id,
      requesterPrincipalId: row.requester_principal_id,
      requesterEmail: row.requester_email,
      status: row.status as SpaceAccessRequestStatus,
      decidedBy: row.decided_by,
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    };
  }

  private toGrant(row: {
    id: string;
    app_id: string;
    principal_id: string;
    scopes: string[];
    granted_at: Date;
    revoked_at: Date | null;
  }): SpaceGrant {
    return {
      id: row.id,
      appId: row.app_id,
      principalId: row.principal_id,
      scopes: row.scopes,
      grantedAt: row.granted_at,
      revokedAt: row.revoked_at,
    };
  }
}
