import { createHash } from "node:crypto";
import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from "@nestjs/common";
import type { MCPFrame, Principal } from "@mavio/core";
import type { Redis } from "@mavio/cache";
import type { Session } from "@mavio/transport";
import { NODE_ID, REDIS } from "./cache.module.js";
import { RpcError } from "./mcp-rpc.js";
import {
  formatResourceUri,
  ResourcesService,
  resourceSettings,
  type ResourceAddress,
  type ResourceTarget,
} from "./resources.service.js";
import { StreamableHttpSessionRegistry } from "./streamable-http.session-registry.js";

const TICK_MS = 10_000;
/** Longer than two ticks, so a slow tick does not lose the lease. */
const LEASE_MS = 30_000;
const SESSION_KEYS_TTL_S = 25 * 60 * 60;
export const MAX_SUBSCRIPTIONS_PER_SESSION = 100;
export const DEFAULT_POLL_SECONDS = 30;
export const MIN_POLL_SECONDS = 5;
/** Stored in place of a hash when the content is known to have moved on. */
const CHANGED = "changed";

const PREFIX = "mavio:rsub:";
const WATCHES = `${PREFIX}watches`;
const subscribersKey = (watch: string): string => `${PREFIX}subs:${watch}`;
const sessionKey = (sid: string): string => `${PREFIX}session:${sid}`;
const leaseKey = (watch: string): string => `${PREFIX}lease:${watch}`;
const seenKey = (watch: string): string => `${PREFIX}seen:${watch}`;

const TAKE_LEASE = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) end
if redis.call('set', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
return 0`;
const DROP_LEASE = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0`;

interface Watcher {
  fingerprint: string;
  dead: boolean;
  stop: () => Promise<void>;
}

/**
 * `resources/subscribe` for all replicas (ADR-028).
 *
 * Subscriptions live in Redis. However many sessions follow a resource, one
 * replica watches it upstream, holding a lease; it subscribes there when the
 * server can announce changes and otherwise reads the resource now and then.
 * A hash of the last content seen lets the next replica notice a change made
 * while nobody was watching.
 */
@Injectable()
export class ResourceSubscriptions implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly watchers = new Map<string, Watcher>();
  /** Work on a watch in progress. Starting a server can take longer than a lease lasts. */
  private readonly jobs = new Map<string, Promise<void>>();
  /** Watches that had no subscriber on the last tick. */
  private readonly idle = new Set<string>();
  private readonly lastError = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private work: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(NODE_ID) private readonly nodeId: string,
    private readonly resources: ResourcesService,
    private readonly streams: StreamableHttpSessionRegistry,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  onModuleDestroy(): Promise<void> {
    return this.stop();
  }

  async subscribe(address: ResourceAddress, principal: Principal | undefined, sessionId: string | undefined): Promise<void> {
    if (!sessionId || !principal) throw new RpcError(-32600, "subscriptions need a Streamable HTTP session");
    const target = await this.resources.target(principal, address);
    const watch = watchId(address, target, principal);
    if (
      (await this.redis.scard(sessionKey(sessionId))) >= MAX_SUBSCRIPTIONS_PER_SESSION &&
      !(await this.redis.sismember(sessionKey(sessionId), watch))
    ) {
      throw new RpcError(-32602, `a session can follow at most ${MAX_SUBSCRIPTIONS_PER_SESSION} resources`);
    }
    // Also proves that the resource exists. Taken before the client reads it, so no change can fall in between.
    const seen = await this.resources.withSession(target, { scope: watchScope(watch) }, async (s) => hash(await this.resources.fetch(s, address.uri)));
    await this.redis.set(seenKey(watch), seen, "NX");
    await this.redis
      .multi()
      .sadd(sessionKey(sessionId), watch)
      .expire(sessionKey(sessionId), SESSION_KEYS_TTL_S)
      .hset(subscribersKey(watch), sessionId, JSON.stringify(principal))
      .hset(WATCHES, watch, JSON.stringify(address))
      .exec();
    void this.tick();
  }

  async unsubscribe(address: ResourceAddress, principal: Principal | undefined, sessionId: string | undefined): Promise<void> {
    if (!sessionId || !principal) throw new RpcError(-32600, "subscriptions need a Streamable HTTP session");
    // Not through target(): someone who lost access must still be able to leave.
    for (const watch of await this.redis.smembers(sessionKey(sessionId))) {
      const stored = await this.redis.hget(WATCHES, watch);
      if (stored && formatResourceUri(JSON.parse(stored) as ResourceAddress) === formatResourceUri(address)) await this.drop(watch, sessionId);
    }
  }

  /** Never rejects. */
  tick(): Promise<void> {
    this.work = this.work
      .then(() => this.reconcile())
      .catch((err: Error) => {
        if (!this.stopped) console.error(`[resources] subscriptions: ${err.message}`);
      });
    return this.work;
  }

  async stop(): Promise<void> {
    if (this.stopped) return this.work;
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.work;
    await Promise.all(this.jobs.values());
    // Another replica can take over at once.
    await Promise.all([...this.watchers.keys()].map((watch) => this.release(watch)));
  }

  private async reconcile(): Promise<void> {
    if (this.stopped) return;
    const watches = await this.redis.hgetall(WATCHES);
    for (const watch of this.watchers.keys()) {
      if (!(watch in watches) && !this.jobs.has(watch)) this.run(watch, () => this.release(watch));
    }
    for (const [watch, address] of Object.entries(watches)) {
      if (this.jobs.has(watch)) await this.takeLease(watch);
      else this.run(watch, () => this.reconcileOne(watch, JSON.parse(address) as ResourceAddress));
    }
  }

  private run(watch: string, job: () => Promise<void>): void {
    const done = job()
      .then(
        () => void this.lastError.delete(watch),
        async (err: Error) => {
          await this.watchers.get(watch)?.stop();
          this.watchers.delete(watch);
          if (this.lastError.get(watch) !== err.message) console.warn(`[resources] cannot watch ${watch}: ${err.message}`);
          this.lastError.set(watch, err.message);
        },
      )
      .finally(() => this.jobs.delete(watch));
    this.jobs.set(watch, done);
  }

  private async takeLease(watch: string): Promise<boolean> {
    return (await this.redis.eval(TAKE_LEASE, 1, leaseKey(watch), this.nodeId, LEASE_MS)) === 1;
  }

  private async reconcileOne(watch: string, address: ResourceAddress): Promise<void> {
    if (!(await this.takeLease(watch))) {
      await this.watchers.get(watch)?.stop();
      this.watchers.delete(watch);
      return;
    }
    const subscribers = await this.subscribers(watch, address);
    if (subscribers.length === 0) {
      // Wait one tick: a client that reconnects often subscribes again.
      if (!this.idle.has(watch)) return void this.idle.add(watch);
      await this.forget(watch, address);
      return;
    }
    this.idle.delete(watch);

    const target = await this.resources.target(subscribers[0]!.principal, address);
    const fingerprint = hash([target.descriptor.transport, resourceSettings(target.descriptor)]);
    const current = this.watchers.get(watch);
    if (current && !current.dead && current.fingerprint === fingerprint) return;
    await current?.stop();
    this.watchers.set(watch, await this.watch(watch, address, target, fingerprint));
  }

  /** Those still connected and still allowed; the others are removed. */
  private async subscribers(watch: string, address: ResourceAddress): Promise<Array<{ sessionId: string; principal: Principal }>> {
    const all = Object.entries(await this.redis.hgetall(subscribersKey(watch)));
    const checked = await Promise.all(
      all.map(async ([sessionId, json]) => {
        const principal = JSON.parse(json) as Principal;
        const keep = (await this.streams.has(sessionId)) && (await this.resources.allowed(principal, address.serverId));
        if (!keep) await this.drop(watch, sessionId);
        return keep ? [{ sessionId, principal }] : [];
      }),
    );
    return checked.flat();
  }

  private async watch(watch: string, address: ResourceAddress, target: ResourceTarget, fingerprint: string): Promise<Watcher> {
    let session: Session | null = null;
    let timer: NodeJS.Timeout | undefined;
    let connected = true;
    let pushes = false;
    const watcher: Watcher = {
      fingerprint,
      dead: false,
      stop: async () => {
        watcher.dead = true;
        clearTimeout(timer);
        // In shared mode the process lives on.
        if (session && pushes) await this.resources.request(session, "resources/unsubscribe", { uri: address.uri }).catch(() => undefined);
        await session?.close().catch(() => undefined);
      },
    };
    const changed = async (seen: string): Promise<void> => {
      if (watcher.dead) return;
      await this.redis.set(seenKey(watch), seen);
      await this.deliver(watch, address);
    };
    const onNotification = (frame: MCPFrame): void => {
      if (frame.method !== "notifications/resources/updated") return;
      if ((frame.params as { uri?: string } | undefined)?.uri !== address.uri) return;
      changed(CHANGED).catch((err: Error) => console.warn(`[resources] update lost: ${err.message}`));
    };
    const compare = async (s: Session): Promise<void> => {
      const now = hash(await this.resources.fetch(s, address.uri));
      if (now !== (await this.redis.get(seenKey(watch)))) await changed(now);
    };
    const opts = { scope: watchScope(watch) };

    try {
      if (target.descriptor.transport.type !== "streamable-http") {
        session = await this.resources.open(target, { ...opts, onNotification, onClose: () => {
          if (connected) watcher.dead = true;
        } });
        pushes = await this.resources.request(session, "resources/subscribe", { uri: address.uri }).then(
          () => true,
          (err: unknown) => {
            if (err instanceof RpcError) return false; // it answered: not supported
            throw err;
          },
        );
        // Subscribed first, so nothing falls between this read and the first announcement.
        await compare(session);
        if (pushes) return watcher;
        connected = false; // on purpose, so not a failure
        await session.close();
        session = null;
      }
      const everyMs = pollSeconds(target) * 1_000;
      const poll = async (): Promise<void> => {
        try {
          await this.resources.withSession(target, opts, compare);
          if (!watcher.dead) timer = setTimeout(() => void poll(), everyMs);
        } catch (err) {
          console.warn(`[resources] ${formatResourceUri(address)}: ${(err as Error).message}`);
          watcher.dead = true; // the next tick starts again
        }
      };
      timer = setTimeout(() => void poll(), everyMs);
      return watcher;
    } catch (err) {
      await watcher.stop();
      throw err;
    }
  }

  private async deliver(watch: string, address: ResourceAddress): Promise<void> {
    const frame: MCPFrame = { jsonrpc: "2.0", method: "notifications/resources/updated", params: { uri: formatResourceUri(address) } };
    for (const { sessionId } of await this.subscribers(watch, address)) await this.streams.pushNotification(sessionId, frame);
  }

  private async drop(watch: string, sessionId: string): Promise<void> {
    await this.redis.multi().hdel(subscribersKey(watch), sessionId).srem(sessionKey(sessionId), watch).exec();
  }

  private async forget(watch: string, address: ResourceAddress): Promise<void> {
    this.idle.delete(watch);
    await this.redis.multi().hdel(WATCHES, watch).del(seenKey(watch)).exec();
    // Someone subscribed meanwhile: put it back; the next tick starts a watcher.
    if ((await this.redis.hlen(subscribersKey(watch))) > 0) await this.redis.hset(WATCHES, watch, JSON.stringify(address));
    await this.release(watch);
  }

  private async release(watch: string): Promise<void> {
    await this.watchers.get(watch)?.stop();
    this.watchers.delete(watch);
    this.lastError.delete(watch);
    await this.redis.eval(DROP_LEASE, 1, leaseKey(watch), this.nodeId).catch(() => undefined);
  }
}

function pollSeconds(target: ResourceTarget): number {
  return Math.max(MIN_POLL_SECONDS, resourceSettings(target.descriptor)?.pollSeconds ?? DEFAULT_POLL_SECONDS);
}

function watchId(address: ResourceAddress, target: ResourceTarget, principal: Principal): string {
  return hash([address.serverId, address.accountId ?? null, address.uri, target.perPrincipal ? principal.id : null]);
}

const watchScope = (watch: string): string => `watch:${watch}`;

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
