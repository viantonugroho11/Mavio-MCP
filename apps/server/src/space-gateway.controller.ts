import { Body, Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import type { Principal } from "@mavio/core";
import type { Redis } from "@mavio/cache";
import { RbacRepository, SpaceRepository } from "@mavio/registry";
import { spaceContextOf, type SpaceContext } from "@mavio/rbac";
import { RouterService, type VisibleTool } from "./router.service.js";
import { RBAC_REPO, SPACE_REPO } from "./rbac.module.js";
import { REDIS } from "./cache.module.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { spaceEnabled } from "./space-oauth.controller.js";
import { buildSpaceOpenApi } from "./space-openapi.js";
import {
  RedisIdempotencyStore,
  frameToHttp,
  isJsonObject,
  requestFingerprint,
  shouldStore,
  validIdempotencyKey,
  type HttpResult,
  type IdempotencyStore,
} from "./space-gateway.js";

/**
 * ADR-030 item 4: `/space/v1` REST gateway. Bearer Space tokens only — no
 * session cookies (no CSRF surface) and no `mk_*` keys (those use `/mcp`).
 * The resolver is called without `sessions`, so cookies are never read here.
 * Every invoke goes through `RouterService.invokeAndReturn`, so RBAC, grant
 * scope, effect ceiling, rate limits, audit and traces all apply.
 */
@Controller("space/v1")
export class SpaceGatewayController {
  private readonly idempotency: IdempotencyStore;

  constructor(
    private readonly router: RouterService,
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    @Inject(SPACE_REPO) private readonly space: SpaceRepository,
    @Inject(REDIS) redis: Redis,
  ) {
    this.idempotency = new RedisIdempotencyStore(redis);
  }

  @Get("tools")
  async list(@Query("server") server: string | undefined, @Req() req: Request, @Res() res: Response): Promise<void> {
    const auth = await this.authenticate(req, res, { needsRead: true });
    if (!auth) return;
    const tools = await this.router.listVisibleTools(auth.principal, { server });
    res.json({ tools: tools.map(toToolSummary) });
  }

  /** OpenAPI 3.1 for exactly the tools this token may call, for client code generation. */
  @Get("openapi.json")
  async openapi(@Req() req: Request, @Res() res: Response): Promise<void> {
    const auth = await this.authenticate(req, res, { needsRead: true });
    if (!auth) return;
    res.setHeader("cache-control", "private, no-store");
    res.json(buildSpaceOpenApi(await this.router.listVisibleTools(auth.principal)));
  }

  @Get("tools/:name")
  async describe(@Param("name") name: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const auth = await this.authenticate(req, res, { needsRead: true });
    if (!auth) return;
    const tool = await this.router.describeVisibleTool(auth.principal, name);
    if (!tool) {
      res.status(404).json({ error: "not_found", message: `tool ${name} not found or not visible` });
      return;
    }
    res.json({
      ...toToolSummary(tool),
      inputSchema: tool.inputSchema,
      ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    });
  }

  /** `POST /space/v1/tools/{serverId}.{tool}:invoke` (Google-style custom method). */
  @Post("tools/:target")
  async invoke(
    @Param("target") target: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!target.endsWith(":invoke")) {
      res.status(404).json({ error: "not_found", message: "use POST /space/v1/tools/{serverId}.{tool}:invoke" });
      return;
    }
    const auth = await this.authenticate(req, res, { needsRead: false });
    if (!auth) return;
    const fqName = target.slice(0, -":invoke".length);
    const args = body === undefined || body === null || (isJsonObject(body) && Object.keys(body).length === 0) ? {} : body;
    if (!isJsonObject(args)) {
      send(res, { status: 422, body: { error: "invalid_arguments", message: "request body must be a JSON object of tool arguments" } });
      return;
    }

    const key = req.header("idempotency-key");
    if (key === undefined) {
      send(res, frameToHttp(await this.router.invokeAndReturn(fqName, args, auth.principal)));
      return;
    }
    if (!validIdempotencyKey(key)) {
      send(res, { status: 400, body: { error: "invalid_idempotency_key", message: "Idempotency-Key must be 1-128 chars of [A-Za-z0-9_-:.]" } });
      return;
    }

    const scope = `${auth.space.appId}:${auth.principal.id}`;
    const fp = requestFingerprint(fqName, args);
    const begin = await this.idempotency.begin(scope, key, fp);
    if (begin.kind === "replay") {
      res.setHeader("idempotent-replayed", "true");
      send(res, begin.result);
      return;
    }
    if (begin.kind === "in_progress") {
      send(res, { status: 409, body: { error: "idempotency_in_progress", message: "a request with this Idempotency-Key is still running" } });
      return;
    }
    if (begin.kind === "mismatch") {
      send(res, { status: 422, body: { error: "idempotency_key_reused", message: "Idempotency-Key was used with a different tool or arguments" } });
      return;
    }

    let result: HttpResult;
    try {
      result = frameToHttp(await this.router.invokeAndReturn(fqName, args, auth.principal));
    } catch (err) {
      await this.idempotency.abandon(scope, key);
      throw err;
    }
    if (shouldStore(result)) await this.idempotency.complete(scope, key, fp, result);
    else await this.idempotency.abandon(scope, key);
    send(res, result);
  }

  private async authenticate(
    req: Request,
    res: Response,
    opts: { needsRead: boolean },
  ): Promise<{ principal: Principal; space: SpaceContext } | null> {
    if (!spaceEnabled()) {
      res.status(404).json({ error: "not_found", message: "Mavio Space is disabled" });
      return null;
    }
    const bearer = /^Bearer\s+mst_/i.test(req.header("authorization") ?? "");
    const principal = bearer
      ? await resolvePrincipalFromRequest(req, this.rbac, { space: this.space }).catch(() => undefined)
      : undefined;
    const space = spaceContextOf(principal?.attributes);
    if (!principal || !space) {
      res.setHeader("www-authenticate", 'Bearer realm="mavio-space"');
      res.status(401).json({ error: "unauthorized", message: "a valid Mavio Space access token is required" });
      return null;
    }
    if (!space.appActive) {
      res.status(403).json({ error: "forbidden", message: "space app is suspended" });
      return null;
    }
    if (opts.needsRead && !space.scopes.includes("tools:read")) {
      res.status(403).json({ error: "forbidden", message: "scope tools:read is required to list tools" });
      return null;
    }
    return { principal, space };
  }
}

function toToolSummary(t: VisibleTool) {
  return { name: t.name, server: t.server, tool: t.tool, description: t.description, effect: t.effect };
}

function send(res: Response, r: HttpResult): void {
  res.status(r.status).json(r.body);
}

