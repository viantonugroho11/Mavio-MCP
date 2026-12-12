import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import type { KafkaTransportDescriptor, MongoTransportDescriptor, RedisTransportDescriptor } from "@mavio/core";
import {
  closeNosqlClient,
  connectMongo,
  connectRedis,
  dispatchKafka,
  dispatchMongo,
  dispatchRedis,
  type NosqlClient,
  type NosqlMeta,
} from "@mavio/import-nosql";

/** Keeps one client per server id for MongoDB and Redis. Kafka opens per read. */
@Injectable()
export class NosqlDispatcher implements OnModuleDestroy {
  private readonly clients = new Map<string, Promise<NosqlClient>>();

  private cached(serverId: string, open: () => Promise<NosqlClient>): Promise<NosqlClient> {
    const hit = this.clients.get(serverId);
    if (hit) return hit;
    const opened = open();
    opened.catch(() => this.clients.delete(serverId));
    this.clients.set(serverId, opened);
    return opened;
  }

  async dispatch(
    serverId: string,
    transport: MongoTransportDescriptor | RedisTransportDescriptor | KafkaTransportDescriptor,
    meta: NosqlMeta,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    if (transport.type === "mongodb" && meta.store === "mongodb") {
      const client = (await this.cached(serverId, () => connectMongo(transport.uri, 5000))) as Awaited<
        ReturnType<typeof connectMongo>
      >;
      return dispatchMongo(client, transport, meta, args);
    }
    if (transport.type === "redis" && meta.store === "redis") {
      const client = (await this.cached(serverId, () => connectRedis(transport.url, 5000))) as Awaited<
        ReturnType<typeof connectRedis>
      >;
      return dispatchRedis(client, meta, args);
    }
    if (transport.type === "kafka" && meta.store === "kafka") {
      return dispatchKafka(transport.brokers, transport.allowedTopics, meta, args);
    }
    throw new Error(`nosql dispatch: transport ${transport.type} does not match tool ${meta.store}`);
  }

  invalidate(serverId: string): void {
    const hit = this.clients.get(serverId);
    if (hit) {
      void hit.then((c) => closeNosqlClient(c)).catch(() => undefined);
      this.clients.delete(serverId);
    }
  }

  async onModuleDestroy(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(
      all.map((p) => p.then((c) => closeNosqlClient(c)).catch(() => undefined)),
    );
  }
}
