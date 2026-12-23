/** Against real brokers: set TEST_KAFKA_BROKERS and TEST_NATS_URL to throwaway ones. */
import { randomUUID } from "node:crypto";
import { jetstreamManager } from "@nats-io/jetstream";
import { connect } from "@nats-io/transport-node";
import kafkajs from "kafkajs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KafkaConsumer } from "./kafka.js";
import { NatsConsumer } from "./nats.js";
import type { BrokerConsumer, BrokerMessage, ConsumerOptions, Verdict } from "./types.js";

const KAFKA = process.env.TEST_KAFKA_BROKERS;
const NATS = process.env.TEST_NATS_URL;
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
}, 60_000);

interface Broker {
  topic: string;
  send: (body: unknown) => Promise<unknown>;
  consumer: (opts: ConsumerOptions) => BrokerConsumer;
}

async function kafka(): Promise<Broker> {
  const topic = `t-${randomUUID()}`;
  const client = new kafkajs.Kafka({ brokers: KAFKA!.split(","), logLevel: kafkajs.logLevel.NOTHING });
  const admin = client.admin();
  await admin.connect();
  await admin.createTopics({ topics: [{ topic, numPartitions: 1 }], waitForLeaders: true });
  await admin.disconnect();
  const producer = client.producer();
  await producer.connect();
  cleanup.push(() => producer.disconnect());
  return {
    topic,
    send: (body) => producer.send({ topic, messages: [{ value: JSON.stringify(body) }] }),
    consumer: (opts) => new KafkaConsumer({ brokers: KAFKA!.split(",") }, opts),
  };
}

async function nats(): Promise<Broker> {
  const id = randomUUID();
  const nc = await connect({ servers: NATS! });
  cleanup.push(() => nc.close());
  const jsm = await jetstreamManager(nc);
  await jsm.streams.add({ name: id, subjects: [`${id}.>`] });
  cleanup.push(() => jsm.streams.delete(id));
  return {
    topic: `${id}.orders`,
    send: async (body) => {
      nc.publish(`${id}.orders`, JSON.stringify(body));
      await nc.flush();
    },
    consumer: (opts) => new NatsConsumer({ servers: [NATS!] }, opts),
  };
}

for (const [label, setup, enabled] of [["Kafka", kafka, KAFKA], ["NATS JetStream", nats, NATS]] as const) {
  describe.runIf(enabled)(label, () => {
    /** A new consumer group starts at the end of the topic, so probe until it has joined. */
    async function join(b: Broker, seen: BrokerMessage[]): Promise<void> {
      await vi.waitFor(async () => {
        await b.send({ probe: true });
        await new Promise((r) => setTimeout(r, 200));
        expect(seen.length).toBeGreaterThan(0);
      }, { timeout: 40_000, interval: 300 });
      await new Promise((r) => setTimeout(r, 1_000));
    }
    const real = (seen: BrokerMessage[]): unknown[] => seen.map((m) => m.body).filter((b) => !(b as { probe?: boolean }).probe);

    function start(b: Broker, name: string, seen: BrokerMessage[], verdict: (body: any) => Verdict | Promise<Verdict> = () => "done"): BrokerConsumer {
      const c = b.consumer({
        name, topic: b.topic, log: () => undefined, onStopped: () => undefined,
        handle: async (m) => {
          seen.push(m);
          return verdict(m.body);
        },
      });
      cleanup.push(() => c.stop());
      return c;
    }

    it("delivers in order, repeats what was not done, and holds later messages back", async () => {
      const b = await setup();
      const seen: BrokerMessage[] = [];
      let refusals = 1;
      await start(b, `g-${randomUUID()}`, seen, (body) => (body.n === 1 && refusals-- > 0 ? "retry" : "done")).start();
      await join(b, seen);
      await b.send({ n: 1 });
      await b.send({ n: 2 });
      await vi.waitFor(() => expect(real(seen)).toEqual([{ n: 1 }, { n: 1 }, { n: 2 }]), { timeout: 20_000 });
      const [first, again] = seen.filter((m) => (m.body as { n?: number }).n === 1);
      expect(first!.id).toBe(again!.id);
    }, 90_000);

    it("hands an unfinished message to the next consumer, and not a finished one", async () => {
      const b = await setup();
      const name = `g-${randomUUID()}`;
      const seen: BrokerMessage[] = [];
      const a = start(b, name, seen, (body) => (body.n === 2 ? "retry" : "done"));
      await a.start();
      await join(b, seen);
      await b.send({ n: 1 });
      await b.send({ n: 2 });
      await vi.waitFor(() => expect(real(seen)).toContainEqual({ n: 2 }), { timeout: 20_000 });
      await a.stop();
      const later: BrokerMessage[] = [];
      await b.send({ n: 3 });
      await start(b, name, later).start();
      await vi.waitFor(() => expect(real(later)).toEqual([{ n: 2 }, { n: 3 }]), { timeout: 40_000 });
    }, 120_000);
  });
}

describe.runIf(NATS)("NATS", () => {
  it("says what to do when no stream stores the subject", async () => {
    const c = new NatsConsumer({ servers: [NATS!] }, { name: "x", topic: `none.${randomUUID()}`, handle: async () => "done", log: () => undefined, onStopped: () => undefined });
    await expect(c.start()).rejects.toThrow("no JetStream stream");
  });

  it("splits a plain subject between consumers of one name", async () => {
    const topic = `plain.${randomUUID()}`;
    const seen: unknown[] = [];
    for (let i = 0; i < 2; i++) {
      const c = new NatsConsumer({ servers: [NATS!], jetstream: false }, {
        name: "g", topic, log: () => undefined, onStopped: () => undefined,
        handle: async (m) => { seen.push(m.body); return "done"; },
      });
      await c.start();
      cleanup.push(() => c.stop());
    }
    const nc = await connect({ servers: NATS! });
    cleanup.push(() => nc.close());
    await nc.flush();
    for (let n = 0; n < 10; n++) nc.publish(topic, `m${n}`);
    await vi.waitFor(() => expect([...seen].sort()).toEqual(Array.from({ length: 10 }, (_, n) => `m${n}`)));
  });
});
