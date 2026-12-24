import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Delete,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import path from "node:path";
import type { Principal } from "@mavio/core";
import { Actions, type PolicyEngine } from "@mavio/rbac";
import { canViewApp, RbacRepository, SpaceRepository, SpaceScopeError, type SpaceApp } from "@mavio/registry";
import { ApiKeyGuard } from "../auth.guard.js";
import { ownWorkspace, RbacGuard, RequirePermission } from "../rbac.guard.js";
import { POLICY_ENGINE, RBAC_REPO, SPACE_REPO } from "../rbac.module.js";
import { AuditService } from "../audit.module.js";
import { RouterService } from "../router.service.js";
import { BridgeRefused, CallRateLimiter } from "./bridge.js";
import { decideCall, modeForViewer, normalizeEffect } from "./approval.js";
import { applyRowFilter, buildActionArgs, type ActionSpec } from "./actions.js";
import { readManifest } from "./manifest.js";
import { toolPayload } from "../tool-payload.js";
import { asHostedApp, hostingDir, hostingEnabled } from "./space-hosting.controller.js";
import { emailOf } from "./principal-email.js";

/**
 * ADR-034 slice 5: sharing, delegation and actions. Every route answers 404
 * while hosting is disabled, the same as the hosting routes.
 *
 * Delegation: when an owner turns it on, viewers run actions with the owner's
 * principal, and raw tool calls are refused. The owner's principal is reloaded
 * from the database on every call; it is never taken from the request.
 */
function assertEnabled(): void {
  if (!hostingEnabled()) throw new NotFoundException();
}

function principalOf(req: Request): Principal {
  const p = (req as Request & { principal?: Principal }).principal;
  if (!p) throw new ForbiddenException("no principal");
  return p;
}

@Controller("api/space/apps")
@UseGuards(ApiKeyGuard, RbacGuard)
export class SpaceSharingController {
  constructor(
    @Inject(SPACE_REPO) private readonly space: SpaceRepository,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    private readonly audit: AuditService,
    private readonly router: RouterService,
  ) {}

  private readonly limiter = new CallRateLimiter();

  // ---- owner settings -------------------------------------------------------

  @Put(":id/visibility")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async setVisibility(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const v = (req.body as { visibility?: unknown } | undefined)?.visibility;
    if (v !== "private" && v !== "org" && v !== "users") {
      throw new BadRequestException('visibility must be "private", "org" or "users"');
    }
    await this.space.setVisibility(app.id, v);
    this.log(p, "space.visibility.change", app.id, { visibility: v });
    return { visibility: v };
  }

  @Put(":id/delegation")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async setDelegation(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const on = (req.body as { delegated?: unknown } | undefined)?.delegated;
    if (typeof on !== "boolean") throw new BadRequestException("delegated must be true or false");
    if (on) {
      // A delegated Space must use actions (ADR-034); refuse if the active bundle has none.
      const actions = await this.activeActions(app.id);
      if (actions.length === 0) {
        throw new BadRequestException("a delegated Space needs at least one action in its manifest");
      }
    }
    await this.space.setDelegated(app.id, on);
    this.log(p, "space.delegation.change", app.id, { delegated: on });
    return { delegated: on };
  }

  @Get(":id/shares")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async listShares(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    return { shares: await this.space.listShares(app.id) };
  }

  @Post(":id/shares")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async addShare(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const email = (req.body as { email?: unknown } | undefined)?.email;
    if (typeof email !== "string") throw new BadRequestException("email is required");
    try {
      await this.space.addShare(app.id, email);
    } catch (err) {
      if (err instanceof SpaceScopeError) throw new BadRequestException(err.message);
      throw err;
    }
    this.log(p, "space.share.add", app.id, {});
    return { shared: true };
  }

  @Delete(":id/shares/:email")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async removeShare(@Param("id") id: string, @Param("email") email: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    await this.space.removeShare(app.id, email);
    this.log(p, "space.share.remove", app.id, {});
    return { removed: true };
  }

  // ---- access requests ------------------------------------------------------

  /** Viewer asks for access. Idempotent while a request is pending. */
  @Post(":id/access-requests")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async requestAccess(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadInWorkspace(id, p);
    const email = emailOf(p);
    if (!email) throw new ForbiddenException("your account has no email; access requests need one");
    if (canViewApp(app, viewerOf(p, email), await this.space.listShares(app.id))) {
      return { status: "already_allowed" };
    }
    const row = await this.space.createAccessRequest({ appId: app.id, principalId: p.id, email });
    this.log(p, "space.access.request", app.id, { requestId: row.id });
    return { requestId: row.id, status: row.status };
  }

  @Get(":id/access-requests")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async listRequests(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    return this.space.listAccessRequests(app.id);
  }

  @Post(":id/access-requests/:requestId/decide")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async decideRequest(
    @Param("id") id: string,
    @Param("requestId") requestId: string,
    @Req() req: Request,
  ): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const approve = (req.body as { approve?: unknown } | undefined)?.approve;
    if (typeof approve !== "boolean") throw new BadRequestException("approve must be true or false");
    // Maker-checker: the approver cannot approve their own request.
    const reqRow = (await this.space.listAccessRequests(app.id)).find((r) => r.id === requestId);
    if (!reqRow) throw new NotFoundException(`access request ${requestId}`);
    if (reqRow.requesterPrincipalId === p.id) {
      throw new ForbiddenException("you cannot decide your own access request");
    }
    try {
      await this.space.decideAccessRequest({ requestId, approverId: p.id, approve });
    } catch (err) {
      if (err instanceof SpaceScopeError) throw new BadRequestException(err.message);
      throw err;
    }
    this.log(p, approve ? "space.access.approve" : "space.access.reject", app.id, { requestId });
    return { requestId, approved: approve };
  }

  // ---- actions --------------------------------------------------------------

  /**
   * Runs one named action for the viewer. Delegated Spaces run it as the owner.
   * Confirmation follows the same 428 rule as raw calls.
   */
  @Post(":id/action")
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async runAction(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const viewer = principalOf(req);
    const app = await this.loadInWorkspace(id, viewer);
    if (app.status !== "active") throw new NotFoundException(`space app ${id}`);
    const shares = await this.space.listShares(app.id);
    if (!canViewApp(app, viewerOf(viewer, emailOf(viewer)), shares)) {
      throw new ForbiddenException("you do not have access to this Space");
    }
    const bundle = await this.space.activeBundle(app.id);
    if (!bundle) throw new NotFoundException("no active bundle");
    const manifest = await readManifest(path.join(hostingDir(), app.id, String(bundle.version)));

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.name !== "string") throw new BadRequestException("name is required");
    const spec = manifest.actions.find((a) => a.name === body.name);
    if (!spec) throw new NotFoundException(`action ${body.name}`);

    let args: Record<string, unknown>;
    try {
      args = buildActionArgs(spec, body.params ?? {});
    } catch (err) {
      if (err instanceof BridgeRefused) throw new BadRequestException({ code: err.code, message: err.message });
      throw err;
    }

    const runner = asHostedApp(await this.runnerFor(app, viewer), app);
    const fqName = spec.tool;
    try {
      this.limiter.take(`${viewer.id}:${app.id}`);
    } catch (err) {
      if (err instanceof BridgeRefused) throw new HttpException({ code: err.code, message: err.message }, 429);
      throw err;
    }
    const visible = await this.router.listVisibleTools(runner, { server: spec.tool.split(".")[0] });
    const entry = visible.find((v) => v.name === fqName);
    if (!entry) throw new ForbiddenException(`tool not available: ${fqName}`);

    const confirmed = body.confirmed === true;
    const effect = normalizeEffect(entry.effect);
    const storedMode = modeForViewer({
      effect,
      storedMode: (await this.space.listToolApprovals(app.id))[fqName],
      runsAsOwner: runner.id === app.ownerPrincipalId,
    });
    if (decideCall({ effect, storedMode, confirmed }).outcome === "confirm") {
      throw new HttpException({ code: "CONFIRMATION_REQUIRED", message: `confirm ${spec.name} to run it` }, 428);
    }

    const frame = await this.router.invokeAndReturn(fqName, args, runner);
    this.log(viewer, "space.action.call", app.id, {
      action: spec.name,
      tool: fqName,
      runAs: runner.id,
      delegated: app.delegated,
      outcome: frame.error ? "error" : "ok",
    });
    if (frame.error) return { ok: false, error: { code: frame.error.code, message: frame.error.message } };
    try {
      return { ok: true, result: this.shapeResult(spec, frame.result, viewer) };
    } catch (err) {
      if (err instanceof BridgeRefused) return { ok: false, error: { code: err.code, message: err.message } };
      throw err;
    }
  }

  // ---- helpers --------------------------------------------------------------

  /** Whoever the tool runs as: the owner when delegated, otherwise the viewer. */
  private async runnerFor(app: SpaceApp, viewer: Principal): Promise<Principal> {
    if (!app.delegated) return viewer;
    const owner = await this.rbac.findById(app.ownerPrincipalId);
    if (!owner || owner.workspaceId !== app.workspaceId) {
      throw new HttpException("owner principal not available", 409);
    }
    // Scopes are API-key scopes; the owner's access comes from RBAC assignments, so none are granted here.
    return { id: owner.id, type: owner.type, workspaceId: owner.workspaceId, scopes: [] } as Principal;
  }

  private shapeResult(spec: ActionSpec, result: unknown, viewer: Principal): unknown {
    if (!spec.rowFilter && !spec.columns) return result;
    // The router returns JSON text; anything that is not a table inside it is refused by applyRowFilter.
    return applyRowFilter(spec, toolPayload(result), emailOf(viewer));
  }

  private async activeActions(appId: string): Promise<ActionSpec[]> {
    const bundle = await this.space.activeBundle(appId);
    if (!bundle) return [];
    return (await readManifest(path.join(hostingDir(), appId, String(bundle.version)))).actions;
  }

  private async loadInWorkspace(id: string, p: Principal): Promise<SpaceApp> {
    let app: SpaceApp;
    try {
      app = await this.space.getApp(id);
    } catch {
      throw new NotFoundException(`space app ${id}`);
    }
    if (app.workspaceId !== p.workspaceId) throw new NotFoundException(`space app ${id}`);
    return app;
  }

  private async loadManaged(id: string, p: Principal): Promise<SpaceApp> {
    const app = await this.loadInWorkspace(id, p);
    if (app.ownerPrincipalId !== p.id && !(await this.canApprove(p))) {
      throw new ForbiddenException("only the app owner or a Space approver can manage this app");
    }
    return app;
  }

  private async canApprove(p: Principal): Promise<boolean> {
    if (p.scopes.includes("*")) return true;
    return (await this.policy.can(p, Actions.SpaceAppApprove, { workspace: p.workspaceId })).allowed;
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

function viewerOf(p: Principal, email: string) {
  return { id: p.id, workspaceId: p.workspaceId, email };
}
