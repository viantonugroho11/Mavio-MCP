import type { MCPFrame, TransportDescriptor } from "@mavio/core";
import { MavioError } from "@mavio/core";
import { StdioTransport } from "./stdio.js";
import { StdioPool, type StdioLeaseOptions, type StdioPoolOptions } from "./stdio-pool.js";
import { INITIALIZED_FRAME, initializeFrame } from "./handshake.js";
import { HttpTransport } from "./http.js";
import { SseTransport } from "./sse.js";
import { WsTransport } from "./ws.js";
import { StreamableHttpTransport } from "./streamable-http.js";

export interface Session {
  send(frame: MCPFrame): Promise<MCPFrame>;
  close(): Promise<void>;
}

export interface SessionEvents {
  /** Messages the server sends on its own. Not available over Streamable HTTP. */
  onNotification?: (frame: MCPFrame) => void;
  /** The connection or process ended, whoever ended it. */
  onClose?: () => void;
}

export type AcquireOptions = StdioLeaseOptions;

export interface Transport {
  readonly kind: TransportDescriptor["type"];
  open(descriptor: TransportDescriptor, events?: SessionEvents): Promise<Session>;
}

export class TransportManager {
  private readonly transports = new Map<string, Transport>();

  private readonly stdioPool: StdioPool;

  constructor(opts: { stdio?: StdioPoolOptions } = {}) {
    this.stdioPool = new StdioPool(opts.stdio);
    this.register(new StdioTransport());
    this.register(new HttpTransport());
    this.register(new SseTransport());
    this.register(new WsTransport());
    this.register(new StreamableHttpTransport());
  }

  register(transport: Transport): void {
    this.transports.set(transport.kind, transport);
  }

  async open(descriptor: TransportDescriptor, events?: SessionEvents): Promise<Session> {
    const impl = this.transports.get(descriptor.type);
    if (!impl) {
      throw new MavioError(
        `no transport registered for ${descriptor.type}`,
        "TRANSPORT_UNSUPPORTED",
      );
    }
    return impl.open(descriptor, events);
  }

  /**
   * A session that is ready for `tools/call`. Stdio servers are kept running and
   * reused; closing the session gives the process back.
   */
  async acquire(descriptor: TransportDescriptor, lease: AcquireOptions): Promise<Session> {
    if (descriptor.type === "stdio") return this.stdioPool.lease(descriptor, lease);
    const session = await this.open(descriptor, lease);
    // Each connection is a new MCP session. Streamable HTTP does this itself, only when needed.
    if (descriptor.type === "sse" || descriptor.type === "ws") {
      try {
        await session.send(initializeFrame());
        await session.send(INITIALIZED_FRAME);
      } catch (err) {
        await session.close().catch(() => undefined);
        throw err;
      }
    }
    return session;
  }

  /** Stop the processes of a server whose settings changed; all servers when no id is given. */
  retire(owner?: string): void {
    this.stdioPool.retireOwner(owner);
  }

  close(): Promise<void> {
    return this.stdioPool.close();
  }
}

export { StdioTransport } from "./stdio.js";
export { StdioProcess, type StdioProcessOptions } from "./stdio-process.js";
export { StdioPool, type StdioLeaseOptions, type StdioPoolOptions } from "./stdio-pool.js";
export { stdioChildEnv } from "./stdio-env.js";
export { HttpTransport } from "./http.js";
export { SseTransport } from "./sse.js";
export { WsTransport } from "./ws.js";
export { StreamableHttpTransport } from "./streamable-http.js";
export {
  MemoryEventStore,
  GAP_EVENT,
  parseEventId,
  type EventStore,
  type StoredEvent,
  type MemoryEventStoreOptions,
} from "./event-store.js";
export {
  MemoryStreamableSessionStore,
  SESSION_TTL_MS,
  type StreamableSessionStore,
  type StreamableSessionMetadata,
} from "./streamable-session-store.js";
