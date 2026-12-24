import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import type { Principal } from "@mavio/core";
import { Actions, type PolicyEngine } from "@mavio/rbac";
import { SpaceRepository, SpaceScopeError, type SpaceApp, type SpaceAppType } from "@mavio/registry";
import { ApiKeyGuard } from "./auth.guard.js";
import { ownWorkspace, RbacGuard, RequirePermission } from "./rbac.guard.js";
import { POLICY_ENGINE, SPACE_REPO } from "./rbac.module.js";
import { AuditService } from "./audit.module.js";

export function requireAppApproval(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MAVIO_SPACE_REQUIRE_APP_APPROVAL !== "false";
}

interface CreateAppBody {
  name?: unknown;
  type?: unknown;
  redirectUris?: unknown;
  allowedScopes?: unknown;
}

function stringArray(v: unknown, field: string): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
    throw new BadRequestException(`${field} must be an array of strings`);
  }
  return v;
}

/** Validates and normalizes the create-app body. Exported for tests. */
export function parseCreateApp(body: CreateAppBody): {
  name: string;
  type: SpaceAppType;
  redirectUris: string[];
  allowedScopes: string[];
} {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) throw new BadRequestException("name is required (max 120 chars)");
  if (body.type !== "confidential" && body.type !== "public") {
    throw new BadRequestException("type must be confidential or public");
  }
  const redirectUris = stringArray(body.redirectUris, "redirectUris");
  for (const uri of redirectUris) {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      throw new BadRequestException(`invalid redirect URI: ${uri}`);
    }
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
    if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
      throw new BadRequestException(`redirect URI must be https (http allowed only for localhost): ${uri}`);
    }
    if (url.hash) throw new BadRequestException(`redirect URI must not contain a fragment: ${uri}`);
  }
  const allowedScopes = stringArray(body.allowedScopes, "allowedScopes");
  if (allowedScopes.length === 0) throw new BadRequestException("allowedScopes must not be empty");
  return { name, type: body.type, redirectUris, allowedScopes };
}

/**
 * ADR-030 item 7 (API half). App owners manage their own apps; holders of
 * `space:app.approve` see every app in the workspace and are the only ones who
 * can activate, suspend, or clear an app for `effect:destructive` (ADR-021).
 */
@Controller("api/space")
@UseGuards(ApiKeyGuard, RbacGuard)
export class SpaceAdminController {
  constructor(
    @Inject(SPACE_REPO) private readonly space: SpaceRepository,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
    private readonly audit: AuditService,
  ) {}

  @Get("apps")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async listApps(@Req() req: Request): Promise<{ apps: SpaceApp[]; canApprove: boolean }> {
    const p = principalOf(req);
    const canApprove = await this.canApprove(p);
    const apps = await this.space.listApps(p.workspaceId);
    return { apps: canApprove ? apps : apps.filter((a) => a.ownerPrincipalId === p.id), canApprove };
  }

  @Post("apps")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async createApp(@Body() body: CreateAppBody, @Req() req: Request): Promise<{ app: SpaceApp; clientSecret?: string }> {
    const p = principalOf(req);
    const input = parseCreateApp(body ?? {});
    const app = await this.guardScope(() =>
      this.space.createApp({ ...input, workspaceId: p.workspaceId, ownerPrincipalId: p.id, requireApproval: requireAppApproval() }),
    );
    const clientSecret = app.type === "confidential" ? await this.space.issueSecret(app.id) : undefined;
    this.log(p, "space.app.create", app.id, { type: app.type, status: app.status });
    return { app, clientSecret };
  }

  @Get("apps/:id")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async getApp(@Param("id") id: string, @Req() req: Request) {
    const { app } = await this.loadManaged(id, req);
    const [secrets, grants] = await Promise.all([this.space.listSecrets(app.id), this.space.listGrantsForApp(app.id)]);
    return { app, secrets, grants, canApprove: await this.canApprove(principalOf(req)) };
  }

  @Post("apps/:id/secrets")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async issueSecret(@Param("id") id: string, @Req() req: Request): Promise<{ clientSecret: string }> {
    const { app, principal } = await this.loadManaged(id, req);
    const clientSecret = await this.guardScope(() => this.space.issueSecret(app.id));
    this.log(principal, "space.app.secret.issue", app.id);
    return { clientSecret };
  }

  @Delete("apps/:id/secrets/:secretId")
  @HttpCode(204)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async revokeSecret(@Param("id") id: string, @Param("secretId") secretId: string, @Req() req: Request): Promise<void> {
    const { app, principal } = await this.loadManaged(id, req);
    await this.space.revokeSecret(app.id, secretId);
    this.log(principal, "space.app.secret.revoke", app.id, { secretId });
  }

  @Delete("apps/:id/grants/:grantId")
  @HttpCode(204)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async revokeAppGrant(@Param("id") id: string, @Param("grantId") grantId: string, @Req() req: Request): Promise<void> {
    const { app, principal } = await this.loadManaged(id, req);
    const grant = await this.space.getGrant(grantId);
    if (!grant || grant.appId !== app.id) throw new NotFoundException(`grant ${grantId}`);
    await this.space.revokeGrant(grantId);
    this.log(principal, "space.grant.revoke", app.id, { grantId, by: "app_manager" });
  }

  @Post("apps/:id/status")
  @RequirePermission(Actions.SpaceAppApprove, ownWorkspace)
  async setStatus(@Param("id") id: string, @Body() body: { status?: unknown }, @Req() req: Request): Promise<{ app: SpaceApp }> {
    const p = principalOf(req);
    const app = await this.loadInWorkspace(id, p);
    if (body?.status !== "active" && body?.status !== "suspended") {
      throw new BadRequestException("status must be active or suspended");
    }
    await this.space.setStatus(app.id, body.status);
    this.log(p, "space.app.status", app.id, { status: body.status });
    return { app: await this.space.getApp(app.id) };
  }

  @Post("apps/:id/destructive")
  @RequirePermission(Actions.SpaceAppApprove, ownWorkspace)
  async setDestructive(@Param("id") id: string, @Body() body: { allowed?: unknown }, @Req() req: Request): Promise<{ app: SpaceApp }> {
    const p = principalOf(req);
    const app = await this.loadInWorkspace(id, p);
    if (typeof body?.allowed !== "boolean") throw new BadRequestException("allowed must be a boolean");
    await this.space.setRequiresApproval(app.id, !body.allowed);
    this.log(p, "space.app.destructive", app.id, { allowed: body.allowed });
    return { app: await this.space.getApp(app.id) };
  }

  /** "My Apps": the signed-in user's own consents. Any authenticated user. */
  @Get("me/grants")
  async myGrants(@Req() req: Request) {
    const p = principalOf(req);
    const grants = await this.space.listGrantsForPrincipal(p.id);
    const apps = new Map<string, SpaceApp>();
    for (const g of grants) {
      if (!apps.has(g.appId)) apps.set(g.appId, await this.space.getApp(g.appId));
    }
    return {
      grants: grants.map((g) => {
        const app = apps.get(g.appId);
        return { ...g, app: app ? { id: app.id, name: app.name, type: app.type, status: app.status } : null };
      }),
    };
  }

  @Delete("me/grants/:grantId")
  @HttpCode(204)
  async revokeMyGrant(@Param("grantId") grantId: string, @Req() req: Request): Promise<void> {
    const p = principalOf(req);
    const grant = await this.space.getGrant(grantId);
    if (!grant || grant.principalId !== p.id) throw new NotFoundException(`grant ${grantId}`);
    await this.space.revokeGrant(grantId);
    this.log(p, "space.grant.revoke", grant.appId, { grantId, by: "user" });
  }

  private async canApprove(p: Principal): Promise<boolean> {
    if (p.scopes.includes("*")) return true;
    return (await this.policy.can(p, Actions.SpaceAppApprove, { workspace: p.workspaceId })).allowed;
  }

  private async loadInWorkspace(id: string, p: Principal): Promise<SpaceApp> {
    let app: SpaceApp;
    try {
      app = await this.space.getApp(id);
    } catch {
      throw new NotFoundException(`space app ${id}`);
    }
    // Same 404 for other workspaces, so app ids cannot be probed.
    if (app.workspaceId !== p.workspaceId) throw new NotFoundException(`space app ${id}`);
    return app;
  }

  /** Owner of the app, or an approver in its workspace. */
  private async loadManaged(id: string, req: Request): Promise<{ app: SpaceApp; principal: Principal }> {
    const principal = principalOf(req);
    const app = await this.loadInWorkspace(id, principal);
    if (app.ownerPrincipalId !== principal.id && !(await this.canApprove(principal))) {
      throw new ForbiddenException("only the app owner or a Space approver can manage this app");
    }
    return { app, principal };
  }

  private async guardScope<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof SpaceScopeError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  private log(p: Principal, action: string, appId: string, metadata: Record<string, unknown> = {}): void {
    this.audit.log({
      actorId: p.id,
      actorType: p.type,
      action,
      resource: { spaceApp: appId },
      outcome: "ok",
      metadata,
    });
  }
}

function principalOf(req: Request): Principal {
  const p = (req as Request & { principal?: Principal }).principal;
  if (!p) throw new ForbiddenException("no principal");
  return p;
}
