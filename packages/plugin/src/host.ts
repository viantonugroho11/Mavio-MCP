import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { MavioError } from "@mavio/core";
import { MAVIO_API_VERSION, type CallOutcome, type InterceptedCall } from "@mavio/sdk";
import type { FromPlugin, ToPlugin } from "./protocol.js";

const ACTIVATE_TIMEOUT_MS = 30_000;
const IMPORTER_TIMEOUT_MS = 60_000;
/** Time for the plugin's own work; waiting for the tool does not count. */
const MIDDLEWARE_TIMEOUT_MS = 10_000;
const STOP_GRACE_MS = 2_000;
const MAX_HEAP_MB = 256;
const LOG_CHARS = 1_000;

export class PluginError extends MavioError {
  constructor(message: string) {
    super(message, "PLUGIN_FAILED");
  }
}

/** Node 24 and older cannot stop a process from using the network. */
export const NETWORK_ENFORCED = process.allowedNodeEnvironmentFlags.has("--allow-net");

export interface PluginHostOptions {
  name: string;
  entry: string;
  /** Folders the plugin may read: its own and its dependencies'. */
  readable: string[];
  network: boolean;
  config: Record<string, unknown>;
  log: (level: "info" | "warn" | "error", msg: string) => void;
  onExit: () => void;
  timeouts?: { middlewareMs?: number };
}

type Next = (args?: Record<string, unknown>) => Promise<CallOutcome>;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer?: NodeJS.Timeout;
  timeoutMs: number;
  next?: Next;
}

/**
 * One plugin in its own process (ADR-008). The process gets none of the server's
 * environment, cannot write files, start programs or load native addons, and
 * reads only `readable`. Node calls these limits a seat belt, not a sandbox for
 * hostile code: enabling a plugin still means trusting its author.
 */
export class PluginHost {
  private child: ChildProcess | null = null;
  private exited: Promise<void> = Promise.resolve();
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private onReady: ((msg: FromPlugin | Error) => void) | null = null;

  constructor(private readonly opts: PluginHostOptions) {}

  get running(): boolean {
    return this.child !== null;
  }

  async start(): Promise<{ importers: string[]; middleware: string[] }> {
    // Beside this file: runner.js when built, runner.ts from source.
    const runner = fileURLToPath(new URL(`./runner${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url));
    const child = spawn(
      process.execPath,
      [
        "--permission",
        ...[runner, ...this.opts.readable].map((path) => `--allow-fs-read=${path}`),
        ...(NETWORK_ENFORCED && this.opts.network ? ["--allow-net"] : []),
        `--max-old-space-size=${MAX_HEAP_MB}`,
        runner,
      ],
      { env: { NODE_ENV: "production" }, stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true },
    );
    this.child = child;
    const onOutput = (level: "info" | "warn") => (chunk: Buffer) => {
      for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) this.opts.log(level, clean(line));
    };
    child.stdout?.on("data", onOutput("info"));
    child.stderr?.on("data", onOutput("warn"));
    child.on("message", (msg) => this.onMessage(msg as FromPlugin));
    this.exited = new Promise((resolve) => {
      const done = (reason: string): void => {
        resolve();
        if (this.child !== child) return;
        this.child = null;
        const err = new PluginError(`plugin ${this.opts.name} stopped (${reason})`);
        this.onReady?.(err);
        for (const id of this.pending.keys()) this.settle(id)?.reject(err);
        this.opts.onExit();
      };
      child.once("exit", (code, signal) => done(signal ?? `code ${code}`));
      child.once("error", (err) => done(err.message));
    });

    const ready = await new Promise<FromPlugin | Error>((resolve) => {
      const timer = setTimeout(() => resolve(new PluginError(`plugin ${this.opts.name} did not start in time`)), ACTIVATE_TIMEOUT_MS);
      this.onReady = (msg) => {
        clearTimeout(timer);
        this.onReady = null;
        resolve(msg);
      };
      this.send({ t: "activate", entry: this.opts.entry, mavioApi: MAVIO_API_VERSION, config: this.opts.config });
    });
    if (ready instanceof Error || ready.t !== "ready") {
      await this.stop();
      throw ready instanceof Error
        ? ready
        : new PluginError(`plugin ${this.opts.name} failed to start: ${ready.t === "failed" ? clean(ready.error) : ready.t}`);
    }
    return { importers: ready.importers, middleware: ready.middleware };
  }

  runImporter(name: string, input: unknown): Promise<unknown> {
    return this.request((id) => ({ t: "importer", id, name, input }), IMPORTER_TIMEOUT_MS);
  }

  async runMiddleware(name: string, call: InterceptedCall, next: Next): Promise<CallOutcome> {
    const value = await this.request(
      (id) => ({ t: "middleware", id, name, call }),
      this.opts.timeouts?.middlewareMs ?? MIDDLEWARE_TIMEOUT_MS,
      next,
    );
    if (!isOutcome(value)) throw new PluginError(`plugin ${this.opts.name} returned no result for ${call.server}.${call.tool}`);
    return { result: value.result, isError: value.isError };
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.child = null; // so that this exit is not reported as a crash
    const err = new PluginError(`plugin ${this.opts.name} was stopped`);
    for (const id of this.pending.keys()) this.settle(id)?.reject(err);
    if (child.connected) child.send({ t: "deactivate" } satisfies ToPlugin, () => undefined);
    const timer = setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    await this.exited;
    clearTimeout(timer);
  }

  private request(build: (id: number) => ToPlugin, timeoutMs: number, next?: Next): Promise<unknown> {
    if (!this.child) return Promise.reject(new PluginError(`plugin ${this.opts.name} is not running`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, timeoutMs, next });
      this.arm(id);
      this.send(build(id));
    });
  }

  private arm(id: number): void {
    const p = this.pending.get(id);
    if (!p) return;
    p.timer = setTimeout(() => {
      this.settle(id)?.reject(new PluginError(`plugin ${this.opts.name} did not answer in time`));
      // Stuck, perhaps in a loop: start a fresh process for the next call.
      this.child?.kill("SIGKILL");
    }, p.timeoutMs);
  }

  private settle(id: number): Pending | undefined {
    const p = this.pending.get(id);
    if (p) clearTimeout(p.timer);
    this.pending.delete(id);
    return p;
  }

  private send(msg: ToPlugin): void {
    if (this.child?.connected) this.child.send(msg, () => undefined);
  }

  /** The plugin can send anything: check before use. */
  private onMessage(msg: FromPlugin): void {
    if (!msg || typeof msg !== "object") return;
    switch (msg.t) {
      case "ready":
        if (isNames(msg.importers) && isNames(msg.middleware)) this.onReady?.(msg);
        break;
      case "failed":
        this.onReady?.(msg);
        break;
      case "result":
        this.settle(msg.id)?.resolve(msg.value);
        break;
      case "error":
        this.settle(msg.id)?.reject(new PluginError(`plugin ${this.opts.name}: ${clean(msg.error)}`));
        break;
      case "log":
        this.opts.log(msg.level === "error" || msg.level === "warn" ? msg.level : "info", clean(msg.msg));
        break;
      case "next": {
        const p = this.pending.get(msg.id);
        const next = p?.next;
        if (!p || !next) return;
        p.next = undefined; // once only: a second call could repeat a side effect
        clearTimeout(p.timer);
        const args = msg.args && typeof msg.args === "object" && !Array.isArray(msg.args) ? msg.args : undefined;
        next(args)
          .then(
            (outcome) => this.send({ t: "next", id: msg.id, outcome }),
            (err: unknown) => this.send({ t: "next-failed", id: msg.id, error: err instanceof Error ? err.message : String(err) }),
          )
          .finally(() => this.arm(msg.id));
      }
    }
  }
}

function clean(value: unknown): string {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").slice(0, LOG_CHARS);
}

function isNames(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

function isOutcome(value: unknown): value is CallOutcome {
  return typeof value === "object" && value !== null && typeof (value as CallOutcome).isError === "boolean";
}
