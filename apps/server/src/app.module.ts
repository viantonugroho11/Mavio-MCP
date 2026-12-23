import { Inject, Module, OnModuleInit } from "@nestjs/common";
import type { MavioMetrics } from "@mavio/observability";
import type { Redis } from "@mavio/cache";
import { METRICS } from "./observability.module.js";
import { AppConfigModule } from "./config.module.js";
import { CacheModule, REDIS, REDIS_PUSH_SUB } from "./cache.module.js";
import { RegistryModule } from "./registry.module.js";
import { RbacModule } from "./rbac.module.js";
import { AuthModule } from "./auth.module.js";
import { AuthController } from "./auth.controller.js";
import { SessionModule } from "./session.module.js";
import { LoginController } from "./login.controller.js";
import { HealthController } from "./health.controller.js";
import { SitesController } from "./sites.controller.js";
import { SseController } from "./sse.controller.js";
import { HealthModule, HealthProber } from "./health.module.js";
import { RouterController } from "./router.controller.js";
import { RouterService } from "./router.service.js";
import { ResourcesService } from "./resources.service.js";
import { ResourceSubscriptions } from "./resource-subscriptions.js";
import { BuiltinRegistration } from "./builtin.registration.js";
import { ServersController } from "./servers.controller.js";
import { ServerAccountsController } from "./server-accounts.controller.js";
import { ImportsController } from "./imports.controller.js";
import { RbacController } from "./principals.controller.js";
import { SnapshotsController } from "./snapshots.controller.js";
import { PlaygroundController } from "./playground.controller.js";
import { ApiKeyGuard } from "./auth.guard.js";
import { RbacGuard } from "./rbac.guard.js";
import { RateLimitInterceptor } from "./rate-limit.interceptor.js";
import { SqlDispatcher } from "./sql-dispatcher.js";
import { NosqlDispatcher } from "./nosql-dispatcher.js";
import { GraphqlDispatcher } from "./graphql-dispatcher.js";
import { PluginModule } from "./plugin.module.js";
import { PluginsController } from "./plugins.controller.js";
import { ObservabilityModule } from "./observability.module.js";
import { MetricsController } from "./metrics.controller.js";
import { AuditModule } from "./audit.module.js";
import { AuditController } from "./audit.controller.js";
import { SseSessionRegistry } from "./sse.registry.js";
import { ExternalRegistryModule } from "./external-registry.module.js";
import { MarketplaceController } from "./marketplace.controller.js";
import { UpstreamAuthModule } from "./upstream-auth.module.js";
import { UpstreamAuthController } from "./upstream-auth.controller.js";
import { UpstreamAdminController } from "./upstream-admin.controller.js";
import { AccountCredentialsController, UserCredentialsController, UserCredentialsService } from "./user-credentials.controller.js";
import { VaultAdminController } from "./vault-admin.controller.js";
import { EventsController } from "./events.controller.js";
import { EventDispatcherService } from "./event-dispatcher.service.js";
import { EventBridgeSupervisor } from "./event-bridge.supervisor.js";
import type { MavioConfig } from "@mavio/config";
import { CONSUMER_FACTORIES, consumerFactories, type ConsumerFactories } from "./event-consumer.js";
import { MAVIO_CONFIG } from "./config.module.js";
import { StreamableHttpController } from "./streamable-http.controller.js";
import { StreamableHttpSessionRegistry } from "./streamable-http.session-registry.js";
import { RedisStreamableSessionStore } from "./redis-streamable-session-store.js";
import { McpSessionStore } from "./mcp-session.store.js";
import { McpSessionsController } from "./mcp-sessions.controller.js";
import { InspectorModule } from "./inspector.module.js";
import { TraceModule } from "./trace.module.js";
import { RetentionService } from "./retention.service.js";
import { TraceController } from "./trace.controller.js";
import { LocalAuthModule } from "./local-auth.module.js";
import { LocalAuthController } from "./local-auth.controller.js";
import { SpaceOAuthController } from "./space-oauth.controller.js";
import { SpaceGatewayController } from "./space-gateway.controller.js";
import { SpaceAdminController } from "./space-admin.controller.js";
import { SpaceHostingController } from "./space-hosting/space-hosting.controller.js";
import { SpaceSharingController } from "./space-hosting/space-sharing.controller.js";

class AppBootstrapService implements OnModuleInit {
  constructor(
    private readonly streamableRegistry: StreamableHttpSessionRegistry,
    @Inject(METRICS) private readonly metrics: MavioMetrics,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(REDIS_PUSH_SUB) private readonly pushSub: Redis,
  ) {}
  onModuleInit(): void {
    this.streamableRegistry.setMetrics(this.metrics);
    this.streamableRegistry.setPubSub(this.redis, this.pushSub);
  }
}

@Module({
  imports: [
    AppConfigModule,
    CacheModule,
    RegistryModule,
    RbacModule,
    AuthModule,
    SessionModule,
    HealthModule,
    PluginModule,
    ObservabilityModule,
    AuditModule,
    ExternalRegistryModule,
    UpstreamAuthModule,
    InspectorModule,
    TraceModule,
    LocalAuthModule,
  ],
  controllers: [
    RouterController,
    ServersController,
    ServerAccountsController,
    ImportsController,
    RbacController,
    SnapshotsController,
    PlaygroundController,
    AuthController,
    LoginController,
    HealthController,
    SitesController,
    SseController,
    StreamableHttpController,
    PluginsController,
    MetricsController,
    AuditController,
    MarketplaceController,
    UpstreamAuthController,
    UpstreamAdminController,
    UserCredentialsController,
    AccountCredentialsController,
    VaultAdminController,
    EventsController,
    TraceController,
    LocalAuthController,
    McpSessionsController,
    SpaceOAuthController,
    SpaceGatewayController,
    SpaceAdminController,
    SpaceHostingController,
    SpaceSharingController,
  ],
  providers: [
    UserCredentialsService,
    RouterService,
    ResourcesService,
    ResourceSubscriptions,
    BuiltinRegistration,
    ApiKeyGuard,
    RbacGuard,
    RateLimitInterceptor,
    SqlDispatcher,
    NosqlDispatcher,
    GraphqlDispatcher,
    HealthProber,
    SseSessionRegistry,
    {
      provide: StreamableHttpSessionRegistry,
      inject: [REDIS],
      useFactory: (redis: Redis): StreamableHttpSessionRegistry =>
        new StreamableHttpSessionRegistry(undefined, new RedisStreamableSessionStore(redis)),
    },
    EventDispatcherService,
    EventBridgeSupervisor,
    {
      provide: CONSUMER_FACTORIES,
      inject: [MAVIO_CONFIG],
      useFactory: (config: MavioConfig): ConsumerFactories => consumerFactories(config.events),
    },
    AppBootstrapService,
    RetentionService,
    // Factory, not a class provider: the constructor takes a plain options
    // object, which Nest would otherwise try to inject as `Object`.
    { provide: McpSessionStore, useFactory: (): McpSessionStore => new McpSessionStore() },
  ],
})
export class AppModule {}
