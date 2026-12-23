import { Global, Inject, Module, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { runMigrations, Registry, EventRouteRepository, createDb, type Database } from "@mavio/registry";
import type { Kysely } from "kysely";
import type { MavioConfig } from "@mavio/config";
import { TransportManager } from "@mavio/transport";
import { MAVIO_CONFIG } from "./config.module.js";
import { stderrLogger } from "./stderr-logger.js";

export const REGISTRY = Symbol("REGISTRY");
export const REGISTRY_DB = Symbol("REGISTRY_DB");
export const TRANSPORT_MANAGER = Symbol("TRANSPORT_MANAGER");
export const EVENT_ROUTE_REPO = Symbol("EVENT_ROUTE_REPO");

@Global()
@Module({
  providers: [
    {
      provide: REGISTRY_DB,
      inject: [MAVIO_CONFIG],
      useFactory: async (config: MavioConfig): Promise<Kysely<Database>> => {
        const db = createDb(config.database.url);
        // ADR-032: apply schema changes before anything else touches the DB.
        if (process.env.MAVIO_AUTO_MIGRATE !== "false") {
          await runMigrations(db);
          console.log("[registry] migrations applied");
        }
        return db;
      },
    },
    {
      provide: REGISTRY,
      inject: [REGISTRY_DB],
      useFactory: (db: Kysely<Database>): Registry => new Registry(db),
    },
    {
      provide: TRANSPORT_MANAGER,
      inject: [MAVIO_CONFIG],
      useFactory: (config: MavioConfig): TransportManager =>
        new TransportManager({ stdio: { ...config.router.stdio, onStderr: stderrLogger() } }),
    },
    {
      provide: EVENT_ROUTE_REPO,
      inject: [REGISTRY_DB],
      useFactory: (db: Kysely<Database>): EventRouteRepository =>
        new EventRouteRepository(db),
    },
  ],
  exports: [REGISTRY, REGISTRY_DB, TRANSPORT_MANAGER, EVENT_ROUTE_REPO],
})
export class RegistryModule implements OnModuleInit, OnModuleDestroy {
  constructor(
    @Inject(MAVIO_CONFIG) private readonly config: MavioConfig,
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(TRANSPORT_MANAGER) private readonly transports: TransportManager,
  ) {}

  async onModuleDestroy(): Promise<void> {
    await this.transports.close();
  }

  async onModuleInit(): Promise<void> {
    for (const s of this.config.servers) {
      await this.registry.register({
        id: s.id,
        workspaceId: s.workspace,
        projectId: s.project,
        name: s.name ?? s.id,
        sourceType: s.source?.type ?? "native",
        transport: s.transport,
        tags: s.tags,
      });
    }
    console.log(`[registry] seeded ${this.config.servers.length} servers from config`);
  }
}
