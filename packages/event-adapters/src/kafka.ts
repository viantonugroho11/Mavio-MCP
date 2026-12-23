import kafkajs, { type Consumer, type SASLOptions } from "kafkajs";
import { parseBody, type BrokerConsumer, type ConsumerOptions } from "./types.js";
import { untilDone } from "./until-done.js";

export interface KafkaConfig {
  brokers: string[];
  ssl?: boolean;
  sasl?: { mechanism: "plain" | "scram-sha-256" | "scram-sha-512"; username: string; password: string };
}

const HEARTBEAT_MS = 3_000;

/** Reads one topic, in order within a partition, and commits after each message. */
export class KafkaConsumer implements BrokerConsumer {
  private readonly consumer: Consumer;
  private readonly stopping = new AbortController();

  constructor(config: KafkaConfig, private readonly opts: ConsumerOptions) {
    const { ERROR, WARN } = kafkajs.logLevel;
    const kafka = new kafkajs.Kafka({
      clientId: "mavio",
      brokers: config.brokers,
      ssl: config.ssl,
      sasl: config.sasl as SASLOptions | undefined,
      logLevel: WARN,
      logCreator: () => ({ level, log }) => opts.log(level === ERROR ? "error" : "warn", log.message),
    });
    this.consumer = kafka.consumer({ groupId: opts.name, allowAutoTopicCreation: false });
  }

  async start(): Promise<void> {
    this.consumer.on(this.consumer.events.CRASH, ({ payload }) => {
      // Otherwise the client restarts by itself.
      if (!payload.restart && !this.stopping.signal.aborted) this.opts.onStopped(payload.error.message);
    });
    try {
      await this.consumer.connect();
      await this.consumer.subscribe({ topic: this.opts.topic, fromBeginning: false });
      await this.consumer.run({
        // One by one, so that a crash repeats at most the message in hand.
        autoCommitThreshold: 1,
        eachMessage: async ({ topic, partition, message, heartbeat }) => {
          const msg = {
            id: `kafka:${topic}/${partition}/${message.offset}`,
            body: message.value === null ? null : parseBody(message.value.toString("utf8")),
          };
          const done = await untilDone(() => this.opts.handle(msg), {
            signal: this.stopping.signal,
            beat: heartbeat,
            beatMs: HEARTBEAT_MS,
          });
          // Throwing leaves the offset where it is.
          if (!done) throw new Error("consumer is stopping");
        },
      });
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    await this.consumer.disconnect();
  }
}
