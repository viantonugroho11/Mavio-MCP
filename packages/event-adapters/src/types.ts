export interface BrokerMessage {
  /** The same on every delivery, so repeats can be matched up. */
  id: string;
  /** Parsed JSON, or the text when it is not JSON. */
  body: unknown;
}

/** `retry`: the message was not dealt with; deliver it again later and nothing after it until then. */
export type Verdict = "done" | "retry";

export interface ConsumerOptions {
  /** Consumers with the same name share the messages between them, across replicas. */
  name: string;
  topic: string;
  handle: (msg: BrokerMessage) => Promise<Verdict>;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  /** The consumer stopped on its own and will not come back. */
  onStopped: (reason: string) => void;
}

export interface BrokerConsumer {
  start(): Promise<void>;
  /** Lets the message being handled finish. A message waiting for a retry goes back to the broker. */
  stop(): Promise<void>;
}

export function parseBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}
