import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { InvalidationBus } from "@mavio/cache";
import type { MavioConfig } from "@mavio/config";
import type { BrokerConsumer, BrokerMessage, Verdict } from "@mavio/event-adapters";
import type { EventRoute, EventRouteRepository, StreamMatch } from "@mavio/registry";
import { INVALIDATION_BUS } from "./cache.module.js";
import { MAVIO_CONFIG } from "./config.module.js";
import { CONSUMER_FACTORIES, type ConsumerFactories } from "./event-consumer.js";
import { EventDispatcherService } from "./event-dispatcher.service.js";
import { matchesFilter, parseFilter } from "./event-filter.js";
import { EVENT_ROUTE_REPO } from "./registry.module.js";

/** Also retries consumers that failed to start, and covers a change message lost by Redis. */
const RECONCILE_MS = 30_000;

/**
 * Refusals from before the tool ran, for a reason that passes or that someone
 * can fix: server not approved or disabled, breaker open, rate limit, account not
 * connected. Any other error may have come after the tool did its work, so the
 * message is not sent again.
 */
const NOT_RUN_CODES = new Set([-32002, -32010, -32011, -32020, -32021]);

interface Running {
  updatedAt: string;
  consumer: BrokerConsumer;
}

/** Runs one broker consumer per approved, enabled Kafka or NATS route, and follows changes to them (ADR-022). */
@Injectable()
export class EventBridgeSupervisor implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly running = new Map<string, Running>();
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    @Inject(EVENT_ROUTE_REPO) private readonly routes: EventRouteRepository,
    @Inject(CONSUMER_FACTORIES) private readonly factories: ConsumerFactories,
    private readonly dispatcher: EventDispatcherService,
    @Inject(INVALIDATION_BUS) private readonly bus: InvalidationBus,
    @Inject(MAVIO_CONFIG) private readonly config: MavioConfig,
  ) {}

  onApplicationBootstrap(): void {
    if (this.factories.size === 0) return;
    this.bus.onEvent((event) => {
      if (event.kind === "event-routes") void this.reconcile();
    });
    this.timer = setInterval(() => void this.reconcile(), RECONCILE_MS);
    // Not awaited: a broker that is down must not keep the server from starting.
    void this.reconcile();
    console.log(`[event-bridge] brokers: ${[...this.factories.keys()].join(", ")}`);
  }

  onModuleDestroy(): Promise<void> {
    return this.stop();
  }

  /** Call after changing a route: this replica and all others pick it up. */
  async routesChanged(): Promise<void> {
    void this.reconcile();
    await this.bus.publish({ kind: "event-routes" });
  }

  /** Never rejects. */
  reconcile(): Promise<void> {
    this.work = this.work
      .then(() => this.apply())
      .catch((err: Error) => console.error(`[event-bridge] could not read the routes: ${err.message}`));
    return this.work;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.work;
    await Promise.all([...this.running.keys()].map((id) => this.halt(id)));
  }

  private async apply(): Promise<void> {
    if (this.stopped || this.factories.size === 0) return;
    const wanted = new Map(
      (await this.routes.list({ approvalStatus: "approved", enabledOnly: true }))
        .filter((r) => this.factories.has(r.sourceType))
        .map((r) => [r.id, r]),
    );
    await Promise.all(
      [...this.running].filter(([id, r]) => wanted.get(id)?.updatedAt !== r.updatedAt).map(([id]) => this.halt(id)),
    );
    await Promise.all([...wanted.values()].filter((r) => !this.running.has(r.id)).map((r) => this.launch(r)));
  }

  private async launch(route: EventRoute): Promise<void> {
    const log = (level: "info" | "warn" | "error", msg: string): void => console[level](`[event-bridge] ${route.id}: ${msg}`);
    try {
      const match = route.match as StreamMatch;
      const conditions = parseFilter(match.filter);
      const consumer = this.factories.get(route.sourceType)!({
        name: `${this.config.events.consumerPrefix}.${route.id}`,
        topic: match.topic,
        log,
        handle: async (msg) => (matchesFilter(conditions, msg.body) ? this.handle(route.id, msg, log) : "done"),
        onStopped: (reason) => {
          log("error", `consumer stopped: ${reason}`);
          // The next reconcile starts a new one.
          if (this.running.get(route.id)?.consumer === consumer) void this.halt(route.id);
        },
      });
      await consumer.start();
      this.running.set(route.id, { updatedAt: route.updatedAt, consumer });
      log("info", `reading ${route.sourceType} ${match.topic}`);
    } catch (err) {
      log("error", `could not start: ${(err as Error).message}`);
    }
  }

  private async halt(id: string): Promise<void> {
    const consumer = this.running.get(id)?.consumer;
    this.running.delete(id);
    await consumer?.stop().catch((err: Error) => console.error(`[event-bridge] ${id}: could not stop: ${err.message}`));
  }

  private async handle(routeId: string, msg: BrokerMessage, log: (level: "warn" | "error", msg: string) => void): Promise<Verdict> {
    const retry = (why: string): Verdict => {
      log("warn", `${msg.id} waits: ${why}`);
      return "retry";
    };
    try {
      const r = await this.dispatcher.dispatch({
        routeId,
        body: msg.body,
        correlationId: msg.id,
        authVerdict: { ok: true, reason: "broker-authenticated" },
      });
      // The route is being changed or its owner is gone; the message is still good.
      if (r.outcome === "not_ready" || r.outcome === "owner_missing") return retry(`${r.outcome} ${r.reason ?? ""}`);
      if (r.outcome === "error" && r.frame?.error) {
        if (NOT_RUN_CODES.has(r.frame.error.code)) return retry(r.frame.error.message);
        log("error", `${msg.id} failed: ${r.frame.error.message}`);
      }
      return "done";
    } catch (err) {
      return retry((err as Error).message);
    }
  }
}
