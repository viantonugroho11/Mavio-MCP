import type { MCPFrame, StdioTransportDescriptor, TransportDescriptor } from "@mavio/core";
import { MavioError } from "@mavio/core";
import type { Session, Transport } from "./index.js";
import { INITIALIZED_FRAME, initializeFrame } from "./handshake.js";
import { stdioChildEnv } from "./stdio-env.js";
import { StdioProcess } from "./stdio-process.js";

/** `npx` may download the server first. */
const HANDSHAKE_TIMEOUT_MS = 60_000;
export const DEFAULT_CALL_TIMEOUT_MS = 5 * 60_000;

interface Pending {
  resolve: (frame: MCPFrame) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface StdioSessionOptions {
  callTimeoutMs?: number;
  onStderr?: (line: string) => void;
  /** Messages the server sends on its own, such as `notifications/resources/updated`. */
  onNotification?: (frame: MCPFrame) => void;
  onExit?: (reason: Error) => void;
}

/** JSON-RPC client for one stdio server. Safe for concurrent calls: ids are its own. */
export class StdioSession implements Session {
  private readonly process: StdioProcess;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  /** A call timed out, so the server may be stuck. */
  timedOut = false;

  constructor(descriptor: StdioTransportDescriptor, private readonly opts: StdioSessionOptions = {}) {
    this.process = new StdioProcess({
      command: descriptor.command,
      args: descriptor.args,
      cwd: descriptor.cwd,
      env: stdioChildEnv(descriptor.env),
      onFrame: (frame) => this.onFrame(frame),
      onExit: (reason) => {
        for (const p of this.pending.values()) {
          clearTimeout(p.timer);
          p.reject(reason);
        }
        this.pending.clear();
        opts.onExit?.(reason);
      },
      onStderr: opts.onStderr,
    });
  }

  get alive(): boolean {
    return this.process.alive;
  }

  /** MCP servers may refuse every request sent before this. */
  async handshake(): Promise<void> {
    const reply = await this.request(initializeFrame(), HANDSHAKE_TIMEOUT_MS);
    if (reply.error) throw new MavioError(`stdio server refused initialize: ${reply.error.message}`, "TRANSPORT_HANDSHAKE");
    this.process.write(INITIALIZED_FRAME);
  }

  async send(frame: MCPFrame): Promise<MCPFrame> {
    if (frame.id === null || frame.id === undefined) {
      this.process.write(frame);
      return frame;
    }
    return this.request(frame, this.opts.callTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);
  }

  close(): Promise<void> {
    return this.process.close();
  }

  private request(frame: MCPFrame, timeoutMs: number): Promise<MCPFrame> {
    const id = this.nextId++;
    return new Promise<MCPFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.timedOut = true;
        if (this.alive) {
          this.process.write({
            jsonrpc: "2.0",
            method: "notifications/cancelled",
            params: { requestId: id, reason: "timeout" },
          });
        }
        reject(new MavioError(`stdio server did not answer within ${timeoutMs} ms`, "TRANSPORT_TIMEOUT"));
      }, timeoutMs);
      this.pending.set(id, {
        // The caller's id, not ours.
        resolve: (reply) => resolve({ ...reply, id: frame.id }),
        reject,
        timer,
      });
      try {
        this.process.write({ ...frame, id });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  private onFrame(frame: MCPFrame): void {
    if (frame.method) {
      if (frame.id === null || frame.id === undefined) this.opts.onNotification?.(frame);
      else this.answer(frame);
      return;
    }
    const pending = this.pending.get(Number(frame.id));
    if (!pending) return;
    this.pending.delete(Number(frame.id));
    clearTimeout(pending.timer);
    pending.resolve(frame);
  }

  /** Requests from the server. Left unanswered, they would leave it waiting. */
  private answer(frame: MCPFrame): void {
    if (!this.alive) return;
    this.process.write(
      frame.method === "ping"
        ? { jsonrpc: "2.0", id: frame.id, result: {} }
        : { jsonrpc: "2.0", id: frame.id, error: { code: -32601, message: `method not supported: ${frame.method}` } },
    );
  }
}

/** Starts a new process for each `open()`. Calls through the router use `StdioPool`. */
export class StdioTransport implements Transport {
  readonly kind = "stdio" as const;

  async open(descriptor: TransportDescriptor): Promise<Session> {
    if (descriptor.type !== "stdio") {
      throw new MavioError("wrong descriptor for stdio transport", "TRANSPORT_MISMATCH");
    }
    return new StdioSession(descriptor);
  }
}
