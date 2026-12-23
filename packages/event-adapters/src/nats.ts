import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { AckPolicy, DeliverPolicy, jetstream, jetstreamManager, type ConsumerMessages } from "@nats-io/jetstream";
import { connect, credsAuthenticator, nanos, type NatsConnection, type Subscription } from "@nats-io/transport-node";
import { parseBody, type BrokerConsumer, type ConsumerOptions } from "./types.js";
import { untilDone } from "./until-done.js";

export interface NatsConfig {
  servers: string[];
  token?: string;
  user?: string;
  pass?: string;
  credsFile?: string;
  tls?: boolean;
  /** False reads plain subjects: messages sent while nobody listens, or during a crash, are lost. */
  jetstream?: boolean;
}

const ACK_WAIT_MS = 30_000;
const BEAT_MS = 10_000;

/** Reads one subject, a message at a time across all replicas. Wildcards work. */
export class NatsConsumer implements BrokerConsumer {
  private readonly stopping = new AbortController();
  private nc: NatsConnection | null = null;
  private source: ConsumerMessages | Subscription | null = null;
  private loop: Promise<void> = Promise.resolve();

  constructor(private readonly config: NatsConfig, private readonly opts: ConsumerOptions) {}

  async start(): Promise<void> {
    const { servers, token, user, pass, credsFile, tls } = this.config;
    const nc = await connect({
      servers,
      name: `mavio ${this.opts.name}`,
      maxReconnectAttempts: -1,
      ...(token ? { token } : {}),
      ...(user ? { user, pass } : {}),
      ...(credsFile ? { authenticator: credsAuthenticator(await readFile(credsFile)) } : {}),
      ...(tls ? { tls: {} } : {}),
    });
    this.nc = nc;
    try {
      if (this.config.jetstream === false) this.loop = this.readSubject(nc);
      else {
        const { stream, messages } = await this.openStream(nc);
        this.loop = this.readStream(nc, stream, messages);
      }
    } catch (err) {
      await this.stop();
      throw err;
    }
    this.loop.then(
      () => this.ended("the subscription ended"),
      (err: Error) => this.ended(err.message),
    );
  }

  async stop(): Promise<void> {
    this.stopping.abort();
    if (this.source && "close" in this.source) void this.source.close();
    else this.source?.unsubscribe();
    await this.loop.catch(() => undefined);
    await this.nc?.close();
  }

  private ended(reason: string): void {
    if (!this.stopping.signal.aborted) this.opts.onStopped(reason);
  }

  private async openStream(nc: NatsConnection): Promise<{ stream: string; messages: ConsumerMessages }> {
    const jsm = await jetstreamManager(nc);
    const stream = await jsm.streams.find(this.opts.topic).catch(() => {
      throw new Error(`no JetStream stream stores ${this.opts.topic}; create one, or set events.nats.jetstream to false`);
    });
    // Names may not hold dots, spaces or wildcards.
    const durable = this.opts.name.replace(/[^A-Za-z0-9_-]/g, "_");
    const settings = { filter_subject: this.opts.topic, ack_wait: nanos(ACK_WAIT_MS), max_deliver: -1, max_ack_pending: 1 };
    const exists = await jsm.consumers.info(stream, durable).then(() => true, () => false);
    if (exists) await jsm.consumers.update(stream, durable, settings);
    else {
      await jsm.consumers.add(stream, {
        ...settings,
        durable_name: durable,
        ack_policy: AckPolicy.Explicit,
        deliver_policy: DeliverPolicy.New,
      });
    }
    const consumer = await jetstream(nc).consumers.get(stream, durable);
    const messages = await consumer.consume({ max_messages: 1 });
    this.source = messages;
    return { stream, messages };
  }

  private async readStream(nc: NatsConnection, stream: string, messages: ConsumerMessages): Promise<void> {
    for await (const m of messages) {
      const msg = { id: `nats:${stream}/${m.seq}`, body: parseBody(m.string()) };
      const done = await untilDone(() => this.opts.handle(msg), {
        signal: this.stopping.signal,
        beat: () => m.working(),
        beatMs: BEAT_MS,
      });
      if (done) m.ack();
      else m.nak();
    }
    await nc.flush();
  }

  private async readSubject(nc: NatsConnection): Promise<void> {
    const sub = nc.subscribe(this.opts.topic, { queue: this.opts.name });
    this.source = sub;
    for await (const m of sub) {
      const msg = { id: `nats:${m.subject}/${randomUUID()}`, body: parseBody(m.string()) };
      await untilDone(() => this.opts.handle(msg), { signal: this.stopping.signal, beat: () => undefined, beatMs: BEAT_MS });
    }
  }
}
