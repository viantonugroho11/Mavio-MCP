import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Post, Req, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import type { InvalidationBus } from "@mavio/cache";
import { MavioError, type Principal } from "@mavio/core";
import { Actions } from "@mavio/rbac";
import { NETWORK_ENFORCED, type PluginManager, type PluginStatus } from "@mavio/plugin";
import type { PluginRepository } from "@mavio/registry";
import { ApiKeyGuard } from "./auth.guard.js";
import { AuditService } from "./audit.module.js";
import { INVALIDATION_BUS } from "./cache.module.js";
import { RbacGuard, RequirePermission } from "./rbac.guard.js";
import { PLUGIN_MANAGER, PLUGIN_REPO } from "./plugin.module.js";

interface PluginView {
  name: string;
  version: string;
  enabled: boolean;
  status: PluginStatus | "not_installed";
  error: string | null;
  mavioApi: string;
  contributes: { importers?: string[]; middleware?: string[] };
  permissions: string[];
  /** False when this Node version cannot hold a plugin to its lack of the network permission. */
  networkEnforced: boolean;
  activatedAt: string | null;
}

@Controller("api/plugins")
@UseGuards(ApiKeyGuard, RbacGuard)
export class PluginsController {
  constructor(
    @Inject(PLUGIN_MANAGER) private readonly manager: PluginManager,
    @Inject(PLUGIN_REPO) private readonly repo: PluginRepository,
    @Inject(INVALIDATION_BUS) private readonly bus: InvalidationBus,
    private readonly audit: AuditService,
  ) {}

  /** `status` is that of the replica that answers. */
  @Get()
  @RequirePermission(Actions.PluginInstall)
  async list(): Promise<PluginView[]> {
    const installed = new Map(this.manager.list().map((p) => [p.name, p] as const));
    return (await this.repo.list()).map((rec) => {
      const p = installed.get(rec.name);
      return {
        name: rec.name,
        version: p?.version ?? rec.version,
        enabled: rec.enabled,
        status: p?.status ?? "not_installed",
        error: p?.error ?? null,
        mavioApi: p?.manifest?.mavioApi ?? "unknown",
        contributes: p?.manifest?.contributes ?? {},
        permissions: p?.manifest?.permissions ?? [],
        networkEnforced: NETWORK_ENFORCED,
        activatedAt: p?.activatedAt?.toISOString() ?? null,
      };
    });
  }

  @Post(":name/enable")
  @RequirePermission(Actions.PluginInstall)
  async enable(@Param("name") name: string, @Req() req: Request): Promise<{ ok: true; enabled: boolean }> {
    await this.change(name, "plugin.enable", req, async () => {
      const p = await this.manager.enable(name);
      return { version: p.version, permissions: p.manifest?.permissions, contributes: p.manifest?.contributes };
    });
    return { ok: true, enabled: true };
  }

  @Post(":name/disable")
  @RequirePermission(Actions.PluginInstall)
  async disable(@Param("name") name: string, @Req() req: Request): Promise<{ ok: true; enabled: boolean }> {
    await this.change(name, "plugin.disable", req, async () => {
      if (this.manager.list().some((p) => p.name === name)) await this.manager.disable(name);
      else if ((await this.repo.list()).some((r) => r.name === name)) await this.repo.setEnabled(name, null);
      else throw new NotFoundException(`plugin ${name} is not installed`);
      return {};
    });
    return { ok: true, enabled: false };
  }

  private async change(name: string, action: string, req: Request, run: () => Promise<Record<string, unknown>>): Promise<void> {
    const log = (outcome: "ok" | "error", metadata: Record<string, unknown>): void =>
      this.audit.logFromRequest(req as Request & { principal?: Principal }, { action, resource: { plugin: name }, outcome, metadata });
    try {
      log("ok", await run());
    } catch (err) {
      log("error", { error: (err as Error).message });
      if (err instanceof MavioError) {
        throw err.code === "PLUGIN_NOT_FOUND" ? new NotFoundException(err.message) : new BadRequestException(err.message);
      }
      throw err;
    }
    await this.bus.publish({ kind: "plugins" });
  }
}
