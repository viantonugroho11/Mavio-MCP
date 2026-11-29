import { Global, Inject, Module } from "@nestjs/common";
import type { Kysely } from "kysely";
import { OidcProviderRepository, type Database } from "@mavio/registry";
import { REGISTRY_DB } from "./registry.module.js";

import { OIDC_PROVIDER_REPO } from "./auth.tokens.js";
import { OidcPolicyService } from "./oidc-policy.service.js";

export { OIDC_PROVIDER_REPO };

@Global()
@Module({
  providers: [
    {
      provide: OIDC_PROVIDER_REPO,
      inject: [REGISTRY_DB],
      useFactory: (db: Kysely<Database>): OidcProviderRepository =>
        new OidcProviderRepository(db),
    },
    OidcPolicyService,
  ],
  exports: [OIDC_PROVIDER_REPO, OidcPolicyService],
})
export class AuthModule {
  constructor(@Inject(OIDC_PROVIDER_REPO) _repo: OidcProviderRepository) {}
}
