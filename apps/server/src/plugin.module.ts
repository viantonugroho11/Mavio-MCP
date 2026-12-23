import { Global, Inject, Module, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import type { Kysely } from "kysely";
import type { InvalidationBus } from "@mavio/cache";
import type { MavioConfig } from "@mavio/config";
import { type Database, PluginRepository } from "@mavio/registry";
import { NETWORK_ENFORCED, PluginManager, type PluginStateStore } from "@mavio/plugin";
import { INVALIDATION_BUS } from "./cache.module.js";
import { MAVIO_CONFIG } from "./config.module.js";
import { REGISTRY_DB } from "./registry.module.js";

export const PLUGIN_MANAGER = Symbol("PLUGIN_MANAGER");
export const PLUGIN_REPO = Symbol("PLUGIN_REPO");

class DbStateStore implements PluginStateStore {
  constructor(private readonly repo: PluginRepository) {}

  /** An enabled row without a manifest predates ADR-008's approval step. It maps to "", which matches nothing. */
  async approved(): Promise<Map<string, string>> {
    const rows = await this.repo.list();
    return new Map(rows.filter((r) => r.enabled).map((r) => [r.name, r.approvedManifest ?? ""]));
  }

  async setApproved(name: string, manifest: string | null): Promise<void> {
    await this.repo.setEnabled(name, manifest);
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PLUGIN_REPO,
      inject: [REGISTRY_DB],
      useFactory: (db: Kysely<Database>): PluginRepository => new PluginRepository(db),
    },
    {
      provide: PLUGIN_MANAGER,
      inject: [PLUGIN_REPO, MAVIO_CONFIG],
      useFactory: (repo: PluginRepository, config: MavioConfig): PluginManager =>
        new PluginManager({ store: new DbStateStore(repo), config: config.plugins.config }),
    },
  ],
  exports: [PLUGIN_MANAGER, PLUGIN_REPO],
})
export class PluginModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(PLUGIN_MANAGER) private readonly manager: PluginManager,
    @Inject(PLUGIN_REPO) private readonly repo: PluginRepository,
    @Inject(INVALIDATION_BUS) private readonly bus: InvalidationBus,
  ) {}

  /** Finishes before the server listens, so no call can get past a plugin that is still starting. */
  async onModuleInit(): Promise<void> {
    const found = await this.manager.discover();
    for (const p of found) await this.repo.upsert({ name: p.name, version: p.version, packageDir: p.packageDir });
    this.bus.onEvent((event) => {
      if (event.kind !== "plugins") return;
      this.manager.sync().catch((err: Error) => console.error(`[plugin] could not apply a change: ${err.message}`));
    });
    await this.manager.sync();

    const installed = new Set(found.map((p) => p.name));
    for (const row of await this.repo.list()) {
      if (row.enabled && !installed.has(row.name)) console.warn(`[plugin] ${row.name} is enabled but not installed here; it is not running`);
    }
    const running = this.manager.list().filter((p) => p.status === "running");
    console.log(`[plugin] ${found.length} installed, ${running.length} running`);
    if (!NETWORK_ENFORCED && running.some((p) => !p.manifest?.permissions.includes("network"))) {
      console.warn(`[plugin] Node ${process.versions.node} cannot block network access: plugins without the network permission can still use it`);
    }
  }

  /** After the HTTP server closed: stopping earlier would let the last calls skip their middleware. */
  async onApplicationShutdown(): Promise<void> {
    await this.manager.close();
  }
}
