import type { MavioConfig } from "@mavio/config";
import { KafkaConsumer, NatsConsumer, type BrokerConsumer, type ConsumerOptions } from "@mavio/event-adapters";

export type ConsumerFactory = (opts: ConsumerOptions) => BrokerConsumer;

/** The brokers this server is configured for, by event route source type (ADR-022). */
export type ConsumerFactories = ReadonlyMap<string, ConsumerFactory>;

export const CONSUMER_FACTORIES = Symbol("CONSUMER_FACTORIES");

export function consumerFactories(events: MavioConfig["events"]): ConsumerFactories {
  const out = new Map<string, ConsumerFactory>();
  const { kafka, nats } = events;
  if (kafka) out.set("kafka", (opts) => new KafkaConsumer(kafka, opts));
  if (nats) out.set("nats", (opts) => new NatsConsumer(nats, opts));
  return out;
}
