import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { MavioConfig } from "@mavio/config";
import type { OidcProviderRepository } from "@mavio/registry";
import { MAVIO_CONFIG } from "./config.module.js";
import { OIDC_PROVIDER_REPO } from "./auth.tokens.js";
import { OPEN_POLICY, type AdminEntry, type AdmissionPolicy } from "./oidc-admission.js";

/**
 * ADR-031: serves the sign-in admission policy declared in `auth.oidc` of the
 * YAML config, and seeds YAML-declared providers into the provider registry.
 * Providers that exist only in the DB (added through the API) get the open
 * policy, which matches the behavior before ADR-031.
 */
@Injectable()
export class OidcPolicyService implements OnModuleInit {
  private readonly policies = new Map<string, AdmissionPolicy>();
  private readonly adminList: AdminEntry[];
  private readonly hdHints = new Map<string, string>();

  constructor(
    @Inject(MAVIO_CONFIG) private readonly config: MavioConfig,
    @Inject(OIDC_PROVIDER_REPO) private readonly repo: OidcProviderRepository,
  ) {
    const oidc = config.auth.oidc;
    for (const p of oidc.providers) {
      this.policies.set(p.id, {
        allowedDomains: p.policy.allowedDomains,
        requireHostedDomain: p.policy.requireHostedDomain,
        requireVerifiedEmail: p.policy.requireVerifiedEmail,
        defaultRole: p.policy.defaultRole,
      });
      if (p.policy.hdHint) this.hdHints.set(p.id, p.policy.hdHint);
    }
    this.adminList = oidc.admins.map((a) => ({ email: a.email, role: a.role }));
  }

  async onModuleInit(): Promise<void> {
    const providers = this.config.auth.oidc.providers;
    for (const p of providers) {
      await this.repo.upsert({
        id: p.id,
        displayName: p.displayName ?? p.id,
        issuerUrl: p.issuer,
        clientId: p.clientId,
        clientSecretRef: p.clientSecretRef,
        redirectUri: p.redirectUri,
        scopes: p.scopes,
        enabled: p.enabled,
      });
    }
    if (providers.length > 0) console.log(`[oidc] seeded ${providers.length} providers from config`);
  }

  policyFor(providerId: string): AdmissionPolicy {
    return this.policies.get(providerId) ?? OPEN_POLICY;
  }

  /** True when the provider is declared in YAML, so the API must not edit it. */
  isConfigured(providerId: string): boolean {
    return this.policies.has(providerId);
  }

  /** Google `hd` account-chooser filter. Convenience only, never a control. */
  hdHintFor(providerId: string): string | undefined {
    return this.hdHints.get(providerId);
  }

  admins(): readonly AdminEntry[] {
    return this.adminList;
  }

  /** Deprecated global fallback, used when a provider sets no `defaultRole`. */
  fallbackRole(): string | undefined {
    return process.env.MAVIO_OIDC_DEFAULT_ROLE || undefined;
  }
}
