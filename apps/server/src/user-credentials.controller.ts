import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Put, Req } from "@nestjs/common";
import type { Request } from "express";
import { Registry, RbacRepository } from "@mavio/registry";
import type { PrincipalUpstreamCredentialsRepository } from "@mavio/upstream-auth";
import { REGISTRY } from "./registry.module.js";
import { RBAC_REPO } from "./rbac.module.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { SessionStore } from "./session.store.js";
import { SESSION_STORE } from "./session.module.js";
import { AuditService, clientIp } from "./audit.module.js";
import { UPSTREAM_CREDS_REPO } from "./upstream-auth.tokens.js";
import { parseUserFieldValues, userCredentialProviderId, userCredentialSpec } from "./upstream-auth.module.js";
import { defaultAccountId } from "@mavio/registry";
import { UnauthorizedError } from "@mavio/core";

const MAX_KEY_LENGTH = 8192;

/**
 * Per-user API keys for servers that declare `metadata.userCredential`.
 * The caller manages only THEIR OWN key. The key is write-only: it is never
 * returned by any endpoint, only whether one is configured.
 */
@Controller("api/servers/:id/credential")
export class UserCredentialsController {
  constructor(
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(UPSTREAM_CREDS_REPO)
    private readonly repo: PrincipalUpstreamCredentialsRepository,
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async status(@Param("id") id: string, @Req() req: Request) {
    const { principalId, spec } = await this.context(id, req);
    const stored = await this.repo.get(principalId, userCredentialProviderId(defaultAccountId(id)));
    const values = spec.fields?.length && stored ? parseUserFieldValues(spec, stored.accessToken) : null;
    return {
      required: true,
      label: spec.label ?? "API key",
      configured: spec.fields?.length ? Boolean(values) : Boolean(stored),
      updatedAt: stored?.updatedAt ?? null,
      fields: spec.fields?.map((f) => ({
        name: f.name,
        label: f.label ?? f.name,
        secret: f.secret !== false,
        // Non-secret values (e.g. a URL) are echoed so the user can see them.
        value: f.secret === false ? (values?.[f.name] ?? "") : undefined,
      })),
    };
  }

  @Put()
  async set(
    @Param("id") id: string,
    @Body() body: { key?: string; values?: Record<string, string> },
    @Req() req: Request,
  ) {
    const { principal, principalId, principalType, spec } = await this.context(id, req);
    let key = typeof body?.key === "string" ? body.key.trim() : "";
    if (spec.fields?.length) {
      const values: Record<string, string> = {};
      for (const f of spec.fields) {
        const v = body?.values?.[f.name];
        if (typeof v !== "string" || !v.trim() || v.length > MAX_KEY_LENGTH) {
          throw new BadRequestException(`${f.label ?? f.name} is required`);
        }
        values[f.name] = v.trim();
      }
      key = JSON.stringify(values);
    }
    if (!key || key.length > MAX_KEY_LENGTH * 4) {
      throw new BadRequestException(`key must be 1-${MAX_KEY_LENGTH} characters`);
    }
    // Single-user "owner" and API-key principals may have no row yet; the vault FK needs one.
    await this.rbac.ensurePrincipal({
      id: principal.id,
      type: principal.type === "service" ? "service" : "user",
      displayName: principal.id,
      workspaceId: principal.workspaceId,
    });
    await this.repo.put({
      principalId,
      providerId: userCredentialProviderId(defaultAccountId(id)),
      accessToken: key,
      tokenType: "ApiKey",
    });
    this.audit.log({
      actorId: principalId,
      actorType: principalType,
      action: "upstream.token.issue",
      resource: { providerId: userCredentialProviderId(defaultAccountId(id)) },
      outcome: "ok",
      metadata: { mode: "user-key" },
      ip: clientIp(req),
    });
    return { ok: true, configured: true };
  }

  @Delete()
  async clear(@Param("id") id: string, @Req() req: Request) {
    const { principalId, principalType } = await this.context(id, req);
    await this.repo.revoke(principalId, userCredentialProviderId(defaultAccountId(id)));
    this.audit.log({
      actorId: principalId,
      actorType: principalType,
      action: "upstream.token.revoke",
      resource: { providerId: userCredentialProviderId(defaultAccountId(id)) },
      outcome: "ok",
      metadata: { mode: "user-key" },
      ip: clientIp(req),
    });
    return { ok: true, configured: false };
  }

  private async context(id: string, req: Request) {
    const principal = await resolvePrincipalFromRequest(req, this.rbac, {
      sessions: this.sessions,
    }).catch(() => undefined);
    if (!principal) throw new UnauthorizedError("mavio session required — log in first");
    const descriptor = await this.registry.get(id);
    const spec = userCredentialSpec(descriptor);
    if (!spec) throw new BadRequestException(`server ${id} does not take per-user credentials`);
    return { principal, principalId: principal.id, principalType: principal.type, spec };
  }
}
