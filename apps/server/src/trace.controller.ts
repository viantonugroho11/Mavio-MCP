import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  Inject,
} from "@nestjs/common";
import type { Request } from "express";
import type { Principal } from "@mavio/core";
import { Actions, type Action, type PolicyEngine } from "@mavio/rbac";
import type { TraceRecord, FailStage } from "@mavio/registry";
import { REDACTED, TraceRepository } from "@mavio/registry";
import { ApiKeyGuard } from "./auth.guard.js";
import { RbacGuard, RequireListPermission, workspaceFilter } from "./rbac.guard.js";
import { POLICY_ENGINE } from "./rbac.module.js";
import { TRACE_REPO } from "./trace.module.js";
import { RouterService } from "./router.service.js";

@Controller("api/traces")
@UseGuards(ApiKeyGuard, RbacGuard)
export class TraceController {
  constructor(
    @Inject(TRACE_REPO) private readonly repo: TraceRepository,
    private readonly router: RouterService,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
  ) {}

  @Get()
  @RequireListPermission(Actions.ServerRead)
  async list(
    @Req() req: Request,
    @Query("server") server?: string,
    @Query("tool") tool?: string,
    @Query("failStage") failStage?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
    @Query("limit") limit?: string,
  ): Promise<TraceRecord[]> {
    return this.repo.list({
      workspaceId: workspaceFilter(req),
      serverId: server,
      toolName: tool,
      failStage: failStage as FailStage | "any" | undefined,
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get(":id")
  async get(@Param("id") id: string, @Req() req: Request): Promise<TraceRecord> {
    return this.loadAuthorized(id, Actions.ServerRead, req);
  }

  @Post(":id/replay")
  async replay(
    @Param("id") id: string,
    @Req() req: Request,
  ): Promise<{ traceId?: string; result: unknown }> {
    const trace = await this.loadAuthorized(id, Actions.ToolInvoke, req);
    const principal = (req as Request & { principal?: Principal }).principal;
    const fqName = `${trace.serverId}.${trace.toolName}`;
    const args = (trace.clientRequest as { args?: Record<string, unknown> }).args ?? {};
    // Stored arguments are redacted; replaying them would send the placeholder.
    if (JSON.stringify(args).includes(REDACTED)) {
      throw new BadRequestException("cannot replay: this call's arguments contained redacted secrets");
    }
    const frame = await this.router.invokeAndReturn(fqName, args, principal);
    return { result: frame.result ?? frame.error };
  }

  /**
   * The route only carries the trace id, so the permission check needs the
   * trace's own server and tool. A denied trace looks the same as a missing one.
   */
  private async loadAuthorized(id: string, action: Action, req: Request): Promise<TraceRecord> {
    const principal = (req as Request & { principal?: Principal }).principal;
    const trace = await this.repo.get(id);
    if (trace && principal) {
      if (principal.scopes.includes("*")) return trace;
      const decision = await this.policy.can(principal, action, {
        workspace: trace.workspaceId,
        server: trace.serverId,
        tool: trace.toolName,
      });
      if (decision.allowed) return trace;
    }
    throw new NotFoundException(`trace ${id} not found`);
  }
}
