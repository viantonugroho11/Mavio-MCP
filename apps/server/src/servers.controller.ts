import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Post, Put, Query, UseGuards } from "@nestjs/common";
import type { Request } from "express";
import type { ServerCapabilities, ServerDescriptor } from "@mavio/core";
import { Actions } from "@mavio/rbac";
import { Registry } from "@mavio/registry";
import { REGISTRY } from "./registry.module.js";
import { ApiKeyGuard } from "./auth.guard.js";
import { RbacGuard, RequirePermission } from "./rbac.guard.js";
import { RouterService } from "./router.service.js";
import type { UserCredentialSpec } from "./upstream-auth.module.js";
import { resourceSettings, type ResourceSettings } from "./resources.service.js";
import { MIN_POLL_SECONDS } from "./resource-subscriptions.js";

@Controller("api/servers")
@UseGuards(ApiKeyGuard, RbacGuard)
export class ServersController {
  constructor(
    @Inject(REGISTRY) private readonly registry: Registry,
    private readonly router: RouterService,
  ) {}

  @Get()
  @RequirePermission(Actions.ServerRead)
  list(@Query("status") status?: string): Promise<ServerDescriptor[]> {
    const allowed = new Set(["pending", "approved", "rejected", "any"]);
    const filter = status && allowed.has(status) ? (status as "pending" | "approved" | "rejected" | "any") : "approved";
    return this.registry.list({ approvalStatus: filter });
  }

  @Get(":id")
  @RequirePermission(Actions.ServerRead, (req: Request) => ({ server: String(req.params.id) }))
  get(@Param("id") id: string): Promise<ServerDescriptor> {
    return this.registry.get(id);
  }

  @Get(":id/capabilities")
  @RequirePermission(Actions.ServerRead, (req: Request) => ({ server: String(req.params.id) }))
  async capabilities(@Param("id") id: string): Promise<ServerCapabilities | { tools: [] }> {
    return (await this.registry.latestCapabilities(id)) ?? { tools: [] };
  }

  /**
   * Admin infrastructure path. Registers a server AND auto-approves it,
   * bypassing the ADR-021 moderation queue. Guarded by `server:admin`
   * (not `server:write`) so that `developer` role — which has
   * `server:write` for read/list of imports — cannot use this endpoint to
   * skip approval. Provisioning scripts / GitOps flows should use a
   * principal with the `admin` role.
   */
  @Post()
  @RequirePermission(Actions.ServerAdmin)
  async register(@Body() body: ServerDescriptor): Promise<ServerDescriptor> {
    const result = await this.registry.register({ ...body, autoApprove: true });
    await this.router.invalidate(body.id);
    return result;
  }

  /**
   * Turn per-user credentials on/off for an existing server (body `null` or
   * `{}` clears). Only touches metadata.userCredential; approval and
   * snapshots are untouched. Needs `server:admin`.
   */
  @Put(":id/user-credential-spec")
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async setUserCredentialSpec(
    @Param("id") id: string,
    @Body() body: UserCredentialSpec | null,
  ): Promise<{ ok: true; userCredential: UserCredentialSpec | null }> {
    const current = await this.registry.get(id);
    const { userCredential: _old, ...rest } = (current.metadata ?? {}) as Record<string, unknown>;
    const enable = body && (body.fields?.length || body.envVar || body.header || body.label);
    const metadata = enable ? { ...rest, userCredential: body } : rest;
    await this.registry.updateSpec(id, { metadata });
    await this.router.invalidate(id);
    return { ok: true, userCredential: enable ? body : null };
  }

  /** Offer the resources of an upstream MCP server to clients (ADR-028), or stop doing so. */
  @Put(":id/resources")
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async setResources(@Param("id") id: string, @Body() body: ResourceSettings): Promise<{ ok: true; resources: ResourceSettings | null }> {
    if (typeof body?.enabled !== "boolean") throw new BadRequestException("enabled must be true or false");
    const { pollSeconds } = body;
    if (pollSeconds !== undefined && !(Number.isInteger(pollSeconds) && pollSeconds >= MIN_POLL_SECONDS && pollSeconds <= 86_400)) {
      throw new BadRequestException(`pollSeconds must be a whole number from ${MIN_POLL_SECONDS} to 86400`);
    }
    const current = await this.registry.get(id);
    const { resources: _old, ...rest } = (current.metadata ?? {}) as Record<string, unknown>;
    const resources: ResourceSettings | null = body.enabled ? { enabled: true, ...(pollSeconds ? { pollSeconds } : {}) } : null;
    const metadata = resources ? { ...rest, resources } : rest;
    if (resources && !resourceSettings({ ...current, metadata })) {
      throw new BadRequestException("only stdio, sse, ws and streamable-http MCP servers have resources");
    }
    await this.registry.updateSpec(id, { metadata });
    await this.router.invalidate(id);
    return { ok: true, resources };
  }

  @Delete(":id")
  @RequirePermission(Actions.ServerAdmin, (req: Request) => ({ server: String(req.params.id) }))
  async remove(@Param("id") id: string): Promise<{ ok: true }> {
    await this.registry.unregister(id);
    await this.router.invalidate(id);
    return { ok: true };
  }
}
