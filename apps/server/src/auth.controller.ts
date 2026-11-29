import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Put,
  UseGuards,
} from "@nestjs/common";
import { Actions } from "@mavio/rbac";
import { OidcProviderRepository, type OidcProvider, type LocalUserRepository } from "@mavio/registry";
import { ApiKeyGuard } from "./auth.guard.js";
import { RbacGuard, RequirePermission } from "./rbac.guard.js";
import { OIDC_PROVIDER_REPO } from "./auth.module.js";
import { LOCAL_USER_REPO } from "./local-auth.module.js";
import { OidcPolicyService } from "./oidc-policy.service.js";

interface UpsertProviderBody {
  displayName: string;
  issuerUrl: string;
  clientId: string;
  clientSecretRef: string;
  redirectUri: string;
  scopes?: string[];
  enabled?: boolean;
}

interface PublicProvider {
  id: string;
  displayName: string;
  loginUrl: string;
  type: "oidc" | "local";
  /** Well-known identity provider, so the console can show its sign-in button. */
  brand?: "google";
}

function toPublic(p: OidcProvider): PublicProvider {
  const brand = isGoogleIssuer(p.issuerUrl) ? "google" : undefined;
  return { id: p.id, displayName: p.displayName, loginUrl: `/auth/${p.id}/login`, type: "oidc", ...(brand ? { brand } : {}) };
}

function isGoogleIssuer(issuer: string): boolean {
  try {
    return new URL(issuer).hostname === "accounts.google.com";
  } catch {
    return false;
  }
}

@Controller()
export class AuthController {
  constructor(
    @Inject(OIDC_PROVIDER_REPO) private readonly repo: OidcProviderRepository,
    @Inject(LOCAL_USER_REPO) private readonly localUsers: LocalUserRepository,
    private readonly policies: OidcPolicyService,
  ) {}

  /**
   * ADR-031: providers declared in YAML are owned by config. Editing one through
   * the API could point it at another issuer and bypass the admission policy.
   */
  private assertNotConfigured(id: string): void {
    if (this.policies.isConfigured(id)) {
      throw new ConflictException(`provider ${id} is declared in the config file; change it there`);
    }
  }

  // Public: enabled providers only, no secrets.
  @Get("auth/providers")
  async listPublic(): Promise<PublicProvider[]> {
    const providers = await this.repo.list(false);
    const result: PublicProvider[] = providers.map(toPublic);
    const localCount = await this.localUsers.count();
    if (localCount > 0) {
      result.push({ id: "local", displayName: "Local account", loginUrl: "/auth/local/login", type: "local" });
    }
    return result;
  }

  // Admin CRUD.
  @Get("api/auth/providers")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.WorkspaceAdmin)
  listAll(): Promise<OidcProvider[]> {
    return this.repo.list(true);
  }

  @Get("api/auth/providers/:id")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.WorkspaceAdmin)
  get(@Param("id") id: string): Promise<OidcProvider> {
    return this.repo.get(id);
  }

  @Put("api/auth/providers/:id")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.WorkspaceAdmin)
  upsert(@Param("id") id: string, @Body() body: UpsertProviderBody): Promise<OidcProvider> {
    this.assertNotConfigured(id);
    return this.repo.upsert({ id, ...body });
  }

  @Delete("api/auth/providers/:id")
  @UseGuards(ApiKeyGuard, RbacGuard)
  @RequirePermission(Actions.WorkspaceAdmin)
  @HttpCode(204)
  async delete(@Param("id") id: string): Promise<void> {
    this.assertNotConfigured(id);
    await this.repo.delete(id);
  }
}
