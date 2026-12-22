import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { Request } from "express";
import { Actions } from "@mavio/rbac";
import { UnauthorizedError } from "@mavio/core";
import {
  AccountLabelConflictError,
  AccountStateError,
  Registry,
  type AccountPatch,
  type ServerAccount,
} from "@mavio/registry";
import { REGISTRY } from "./registry.module.js";
import { RBAC_REPO } from "./rbac.module.js";
import { SESSION_STORE } from "./session.module.js";
import { SessionStore } from "./session.store.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { RouterService, type AccountProbeResult } from "./router.service.js";
import type { RbacRepository } from "@mavio/registry";
import { ApiKeyGuard } from "./auth.guard.js";
import { RbacGuard, RequirePermission } from "./rbac.guard.js";
import {
  redactOverrides,
  restoreMaskedSecrets,
  validateAccountLabel,
  validateOverrides,
} from "./account-validation.js";

interface AccountView {
  id: string;
  label: string;
  isDefault: boolean;
  enabled: boolean;
  transportOverrides: Record<string, unknown>;
}

/**
 * Child accounts of one MCP server (docs/plans/multi-account-servers.md, phase 4).
 * Reads need server:read; every change needs server:admin, like server removal.
 * Responses never include header or env values.
 */
@Controller("api/servers/:id/accounts")
@UseGuards(ApiKeyGuard, RbacGuard)
export class ServerAccountsController {
  constructor(
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    private readonly router: RouterService,
  ) {}

  @Get()
  @RequirePermission(Actions.ServerRead, (req: Request) => ({ server: String(req.params.id) }))
  async list(@Param("id") id: string): Promise<AccountView[]> {
    await this.registry.get(id);
    return (await this.registry.accounts.list(id)).map(view);
  }

  @Post()
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async create(
    @Param("id") id: string,
    @Body() body: { label?: unknown; transportOverrides?: unknown },
  ): Promise<AccountView> {
    const server = await this.registry.get(id);
    const label = validateAccountLabel(body?.label);
    const transportOverrides = validateOverrides(body?.transportOverrides, server.transport.type);
    return guard(async () => view(await this.registry.accounts.create(id, { label, transportOverrides })));
  }

  @Patch(":accountId")
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async update(
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Body() body: { label?: unknown; enabled?: unknown; isDefault?: unknown; transportOverrides?: unknown },
  ): Promise<AccountView> {
    const server = await this.registry.get(id);
    const patch: AccountPatch = {};
    if (body?.label !== undefined) patch.label = validateAccountLabel(body.label);
    if (body?.enabled !== undefined) {
      if (typeof body.enabled !== "boolean") throw new BadRequestException("enabled must be a boolean");
      patch.enabled = body.enabled;
    }
    if (body?.isDefault !== undefined) {
      if (typeof body.isDefault !== "boolean") throw new BadRequestException("isDefault must be a boolean");
      patch.isDefault = body.isDefault;
    }
    if (body?.transportOverrides !== undefined) {
      const current = await this.registry.accounts.resolve(id, accountId);
      const restored = restoreMaskedSecrets(body.transportOverrides, current.transportOverrides);
      patch.transportOverrides = validateOverrides(restored, server.transport.type);
    }
    if (Object.keys(patch).length === 0) throw new BadRequestException("no changes given");
    return guard(async () => view(await this.registry.accounts.update(id, accountId, patch)));
  }

  /**
   * Live check of one account: opens its transport with the caller's credential
   * and runs tools/list. Upstream failures are returned as ok=false, not as HTTP errors.
   */
  @Post(":accountId/test")
  @RequirePermission(Actions.ServerRead, (req: Request) => ({ server: String(req.params.id) }))
  async test(
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Req() req: Request,
  ): Promise<AccountProbeResult> {
    const principal = await resolvePrincipalFromRequest(req, this.rbac, { sessions: this.sessions }).catch(
      () => undefined,
    );
    if (!principal) throw new UnauthorizedError("mavio session required — log in first");
    return this.router.probeAccount(principal, id, accountId);
  }

  @Delete(":accountId")
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async remove(@Param("id") id: string, @Param("accountId") accountId: string): Promise<{ ok: true }> {
    await guard(() => this.registry.accounts.remove(id, accountId));
    return { ok: true };
  }
}

function view(account: ServerAccount): AccountView {
  return {
    id: account.id,
    label: account.label,
    isDefault: account.isDefault,
    enabled: account.enabled,
    transportOverrides: redactOverrides(account.transportOverrides),
  };
}

/** Map repository state errors to HTTP 409; everything else propagates unchanged. */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof AccountStateError || err instanceof AccountLabelConflictError) {
      throw new ConflictException(err.message);
    }
    throw err;
  }
}
