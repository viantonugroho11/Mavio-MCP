import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { rename, rm } from "node:fs/promises";
import path from "node:path";
import type { Principal } from "@mavio/core";
import { Actions, type PolicyEngine } from "@mavio/rbac";
import { NotFoundError } from "@mavio/core";
import { canViewApp, hostedSpaceContext, SpaceRepository, type SpaceApp } from "@mavio/registry";
import { ApiKeyGuard } from "../auth.guard.js";
import { ownWorkspace, RbacGuard, RequirePermission } from "../rbac.guard.js";
import { POLICY_ENGINE, SPACE_REPO } from "../rbac.module.js";
import { AuditService } from "../audit.module.js";
import { BUNDLE_LIMITS, BundleRejected } from "./bundle-check.js";
import { extractBundle } from "./extract.js";
import { buildSigSegment, bundleHeaders, resolveBundlePath, verifySigSegment } from "./serve.js";
import { BRIDGE_SDK_JS } from "./sdk.js";
import { decideCall, modeForViewer, normalizeEffect } from "./approval.js";
import { BridgeRefused, CallRateLimiter, validateCallMessage } from "./bridge.js";
import { readManifest } from "./manifest.js";
import { RouterService } from "../router.service.js";
import { emailOf } from "./principal-email.js";

/**
 * ADR-034 hosting routes. Disabled unless MAVIO_SPACE_HOSTING_ENABLED=true, and
 * every route answers 404 while disabled (same pattern as /space/v1).
 *
 * Management (upload, activate, frame URL) sits behind the API key. Serving is
 * public: the sandboxed frame sends no credentials, so each file request is
 * authorized by the capability segment in its path.
 */

export function hostingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MAVIO_SPACE_HOSTING_ENABLED === "true";
}

export function hostingDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.MAVIO_SPACE_HOSTING_DIR ?? "data/space-apps");
}

/** Key for capability MACs. Required when hosting is enabled, at least 32 chars. */
export function hostingSecret(env: NodeJS.ProcessEnv = process.env): string {
  const s = env.MAVIO_SPACE_HOSTING_SECRET ?? "";
  if (s.length < 32) {
    throw new Error("MAVIO_SPACE_HOSTING_SECRET must be set (at least 32 characters) when hosting is enabled");
  }
  return s;
}

/** Origin allowed to frame hosted apps. Defaults to same-origin only. */
export function frameAncestors(env: NodeJS.ProcessEnv = process.env): string {
  const origin = env.MAVIO_PORTAL_ORIGIN;
  if (!origin) return "'self'";
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    throw new Error(`MAVIO_PORTAL_ORIGIN is not a URL: ${origin}`);
  }
  if (url.protocol !== "https:" && url.hostname !== "localhost") {
    throw new Error("MAVIO_PORTAL_ORIGIN must be https (http allowed only for localhost)");
  }
  return url.origin;
}

/** Stable, non-reversible viewer key used inside frame URLs. Never the raw id. */
export function viewerKey(principalId: string): string {
  return createHash("sha256").update(principalId).digest("hex").slice(0, 32);
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
};

export function contentTypeFor(file: string): string {
  return CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
}

function principalOf(req: Request): Principal {
  const p = (req as Request & { principal?: Principal }).principal;
  if (!p) throw new ForbiddenException("no principal");
  return p;
}

/**
 * The principal a hosted page's call runs as. Carrying the app's Space context
 * makes the router enforce the app's approved scopes and record the app.
 */
export function asHostedApp(p: Principal, app: SpaceApp): Principal {
  return { ...p, attributes: { ...p.attributes, space: hostedSpaceContext(app) } };
}

function assertEnabled(): void {
  if (!hostingEnabled()) throw new NotFoundException();
}

@Controller()
export class SpaceHostingController {
  constructor(
    @Inject(SPACE_REPO) private readonly space: SpaceRepository,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
    private readonly audit: AuditService,
    private readonly router: RouterService,
  ) {}

  private readonly limiter = new CallRateLimiter();

  /** Uploads a tar bundle as a new, inactive version. Body is the raw archive. */
  @Post("api/space/apps/:id/bundle")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async upload(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const archive = await readBody(req, BUNDLE_LIMITS.maxBundleBytes);

    // Extract into a staging name first: the version number comes from the repo
    // only after the archive has passed every check.
    const staging = path.join(hostingDir(), app.id, `.staging-${randomUUID()}`);
    let extracted;
    try {
      extracted = await extractBundle(archive, staging);
      await readManifest(staging);
    } catch (err) {
      await rm(staging, { recursive: true, force: true });
      if (err instanceof BundleRejected) throw new BadRequestException(`${err.code}: ${err.message}`);
      throw err;
    }
    let bundle;
    try {
      bundle = await this.space.createBundleVersion({
        appId: app.id,
        sha256: extracted.sha256,
        fileCount: extracted.fileCount,
        totalBytes: extracted.totalBytes,
      });
      await rename(staging, path.join(hostingDir(), app.id, String(bundle.version)));
    } catch (err) {
      await rm(staging, { recursive: true, force: true });
      throw err;
    }
    this.log(p, "space.bundle.upload", app.id, { version: bundle.version, sha256: bundle.sha256 });
    return { version: bundle.version, sha256: bundle.sha256, fileCount: bundle.fileCount, totalBytes: bundle.totalBytes };
  }

  @Post("api/space/apps/:id/bundle/:version/activate")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async activate(@Param("id") id: string, @Param("version") version: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const n = Number(version);
    if (!Number.isSafeInteger(n) || n < 1) throw new BadRequestException("version must be a positive integer");
    try {
      await this.space.activateBundle(app.id, n);
    } catch (err) {
      if (err instanceof NotFoundError) throw new NotFoundException(err.message);
      throw err;
    }
    this.log(p, "space.bundle.activate", app.id, { version: n });
    return { active: n };
  }

  /** Returns the frame URL for the caller. Owner or approver only in this slice. */
  @Get("api/space/apps/:id/frame-url")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async frameUrl(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadInWorkspace(id, p);
    const shares = await this.space.listShares(app.id);
    if (!canViewApp(app, { id: p.id, workspaceId: p.workspaceId, email: emailOf(p) }, shares)) {
      throw new ForbiddenException("you do not have access to this Space");
    }
    const bundle = await this.space.activeBundle(app.id);
    if (!bundle) throw new NotFoundException("no active bundle");
    const key = viewerKey(p.id);
    const exp = Math.floor(Date.now() / 1000) + 15 * 60;
    const seg = buildSigSegment(hostingSecret(), app.id, key, exp);
    return { url: `/s/${app.id}/app/${key}/${seg}/` };
  }

  /** Sets the approval mode of one tool. Owner or approver only (ADR-034). */
  @Post("api/space/apps/:id/tools/:tool/approval")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.SpaceAppCreate, ownWorkspace)
  async setApproval(@Param("id") id: string, @Param("tool") tool: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadManaged(id, p);
    const body = (req.body ?? {}) as { mode?: unknown };
    if (body.mode !== "auto" && body.mode !== "ask") {
      throw new BadRequestException('mode must be "auto" or "ask"');
    }
    if (!tool || tool.length > 200) throw new BadRequestException("tool name is required");
    await this.space.setToolApproval(app.id, tool, body.mode);
    this.log(p, "space.approval.change", app.id, { tool, mode: body.mode });
    return { tool, mode: body.mode };
  }

  /**
   * Executes one tool call for the portal host. The page never reaches this
   * route: the portal's bridge handler forwards validated page messages here
   * with the viewer's session, and sets `confirmed` only after the viewer
   * confirms in the portal dialog.
   */
  @Post("api/space/apps/:id/call")
  @UseGuards(ApiKeyGuard)
  async call(@Param("id") id: string, @Req() req: Request): Promise<unknown> {
    assertEnabled();
    const p = principalOf(req);
    const app = await this.loadInWorkspace(id, p);
    if (app.status !== "active") throw new NotFoundException(`space app ${id}`);
    // Delegated Spaces are actions-only (ADR-034): raw tool calls are refused.
    if (app.delegated) throw new ForbiddenException({ code: "ACTIONS_ONLY", message: "this Space uses actions only" });
    const shares = await this.space.listShares(app.id);
    if (!canViewApp(app, { id: p.id, workspaceId: p.workspaceId, email: emailOf(p) }, shares)) {
      throw new ForbiddenException("you do not have access to this Space");
    }
    const bundle = await this.space.activeBundle(app.id);
    if (!bundle) throw new NotFoundException("no active bundle");

    const dir = path.join(hostingDir(), app.id, String(bundle.version));
    const manifest = await readManifest(dir).catch(() => {
      throw new HttpException("active bundle has no valid manifest", HttpStatus.CONFLICT);
    });
    const body = (req.body ?? {}) as Record<string, unknown>;
    let msg;
    try {
      msg = validateCallMessage(
        { type: "call", id: body.id, integration: body.integration, tool: body.tool, args: body.args },
        new Set(manifest.tools),
      );
    } catch (err) {
      if (err instanceof BridgeRefused) throw new BadRequestException({ code: err.code, message: err.message });
      throw err;
    }
    const confirmed = body.confirmed === true;

    try {
      this.limiter.take(`${p.id}:${app.id}`);
    } catch (err) {
      if (err instanceof BridgeRefused) throw new HttpException({ code: err.code, message: err.message }, 429);
      throw err;
    }

    const fqName = `${msg.integration}.${msg.tool}`;
    const runner = asHostedApp(p, app);
    const visible = await this.router.listVisibleTools(runner, { server: msg.integration });
    const entry = visible.find((v) => v.name === fqName);
    if (!entry) throw new ForbiddenException(`tool not available to you: ${fqName}`);

    const effect = normalizeEffect(entry.effect);
    const storedMode = modeForViewer({
      effect,
      storedMode: (await this.space.listToolApprovals(app.id))[fqName],
      runsAsOwner: p.id === app.ownerPrincipalId,
    });
    const decision = decideCall({ effect, storedMode, confirmed });
    if (decision.outcome === "confirm") {
      throw new HttpException({ code: "CONFIRMATION_REQUIRED", message: `confirm ${fqName} to run it` }, 428);
    }

    const frame = await this.router.invokeAndReturn(fqName, msg.args, runner);
    const failed = frame.error !== undefined;
    this.log(p, "space.tool.call", app.id, { tool: fqName, outcome: failed ? "error" : "ok" });
    if (failed) return { id: msg.id, ok: false, error: { code: frame.error!.code, message: frame.error!.message } };
    return { id: msg.id, ok: true, result: frame.result };
  }

  /** Bridge SDK for hosted pages. Static, carries no credentials. */
  @Get("s/_sdk/mavio.js")
  sdk(@Res() res: Response): void {
    if (!hostingEnabled()) return notFound(res);
    res.setHeader("Content-Type", "text/javascript; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.end(BRIDGE_SDK_JS);
  }

  /** Serves one file of the active bundle. Public: authorized by the path segment. */
  @Get("s/:id/app/:key/:sig/*rest")
  async serve(
    @Param("id") id: string,
    @Param("key") key: string,
    @Param("sig") sig: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!hostingEnabled()) return notFound(res);
    const now = Math.floor(Date.now() / 1000);
    if (!verifySigSegment(hostingSecret(), id, key, sig, now)) return notFound(res);

    let app: SpaceApp;
    try {
      app = await this.space.getApp(id);
    } catch {
      return notFound(res);
    }
    if (app.status !== "active") return notFound(res);
    const bundle = await this.space.activeBundle(app.id);
    if (!bundle) return notFound(res);

    const root = path.join(hostingDir(), app.id, String(bundle.version));
    const restParam = (req.params as Record<string, string | string[] | undefined>)["rest"];
    const rest = Array.isArray(restParam) ? restParam.join("/") : (restParam ?? "");
    const file = resolveBundlePath(root, rest);
    if (!file || !existsSync(file) || !statSync(file).isFile()) return notFound(res);

    const headers = bundleHeaders(frameAncestors());
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.setHeader("Content-Type", contentTypeFor(file));
    res.setHeader("Content-Length", String(statSync(file).size));
    createReadStream(file).pipe(res);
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
    let app: SpaceApp;
    try {
      app = await this.space.getApp(id);
    } catch {
      throw new NotFoundException(`space app ${id}`);
    }
    if (app.workspaceId !== p.workspaceId) throw new NotFoundException(`space app ${id}`);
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

function notFound(res: Response): void {
  res.status(404).end();
}

/** Reads the raw request body, refusing anything over `limit` bytes. */
async function readBody(req: Request, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const b = chunk as Buffer;
    total += b.length;
    if (total > limit) throw new BadRequestException("BUNDLE_TOO_LARGE: archive exceeds size limit");
    chunks.push(b);
  }
  return Buffer.concat(chunks);
}
