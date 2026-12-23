import { createHash } from "node:crypto";
import type { StdioTransportDescriptor } from "@mavio/core";
import { MavioError } from "@mavio/core";
import type { Session, SessionEvents } from "./index.js";
import { StdioSession } from "./stdio.js";

export interface StdioPoolOptions {
  /** Stop a process that has served nothing for this long. */
  idleMs?: number;
  /** Processes kept at once, across all servers. */
  maxProcesses?: number;
  callTimeoutMs?: number;
  onStderr?: (owner: string, line: string) => void;
}

export interface StdioLeaseOptions extends SessionEvents {
  /** The registry server id. */
  owner: string;
  /** The MCP session (and caller) the process belongs to; ignored in `shared` mode. */
  scope?: string;
}

interface Entry {
  key: string;
  owner: string;
  session: StdioSession;
  ready: Promise<void>;
  leases: number;
  listeners: Set<SessionEvents>;
  lastUsed: number;
  /** No new calls; closed when the last lease ends. */
  retired: boolean;
}

interface Failure {
  count: number;
  retryAt: number;
}

const DEFAULT_IDLE_MS = 5 * 60_000;
const DEFAULT_MAX_PROCESSES = 32;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

/**
 * Keeps stdio servers running between calls (ADR-026).
 *
 * `per-session` (default) gives every MCP session its own process, so state kept
 * by a server never reaches another caller; a call outside a session gets a
 * process of its own. `shared` uses one process for everyone. In both modes the
 * full launch settings are part of the key, so two sets of credentials never
 * share a process.
 */
export class StdioPool {
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Map<string, Failure>();
  private readonly idleMs: number;
  private readonly maxProcesses: number;
  private reaper: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly opts: StdioPoolOptions = {}) {
    this.idleMs = opts.idleMs ?? DEFAULT_IDLE_MS;
    this.maxProcesses = opts.maxProcesses ?? DEFAULT_MAX_PROCESSES;
  }

  get size(): number {
    return this.entries.size;
  }

  /** `close()` on the result returns the process to the pool. */
  async lease(descriptor: StdioTransportDescriptor, { owner, scope, onNotification, onClose }: StdioLeaseOptions): Promise<Session> {
    if (this.closed) throw new MavioError("stdio pool is closed", "TRANSPORT_CLOSED");
    const launch = fingerprint(owner, descriptor);
    const shared = descriptor.mode === "shared";
    const reusable = shared || scope !== undefined;
    const key = shared ? launch : `${launch}:${scope ?? `once-${++onceCounter}`}`;

    let entry = this.entries.get(key);
    if (!entry || entry.retired || !entry.session.alive) {
      if (entry) this.retire(entry);
      this.assertNotBackingOff(launch);
      this.makeRoom();
      entry = this.start(key, owner, launch, descriptor);
    }
    entry.leases++;
    entry.lastUsed = Date.now();
    const leased = entry;
    const listener: SessionEvents = { onNotification, onClose };
    leased.listeners.add(listener);
    let returned = false;
    const giveBack = (): void => {
      if (returned) return;
      returned = true;
      leased.listeners.delete(listener);
      leased.leases--;
      leased.lastUsed = Date.now();
      if (!reusable || leased.session.timedOut) this.retire(leased);
      else if (leased.retired) this.closeIfUnused(leased);
    };
    try {
      await leased.ready;
    } catch (err) {
      giveBack();
      throw err;
    }
    return {
      send: async (frame) => {
        const reply = await leased.session.send(frame);
        this.failures.delete(launch);
        return reply;
      },
      close: async () => giveBack(),
    };
  }

  /** Stop the processes of one server, letting calls in flight finish. */
  retireOwner(owner?: string): void {
    for (const entry of this.entries.values()) {
      if (owner === undefined || entry.owner === owner) this.retire(entry);
    }
    this.failures.clear();
  }

  reapIdle(now = Date.now()): void {
    for (const entry of this.entries.values()) {
      if (entry.leases === 0 && now - entry.lastUsed >= this.idleMs) this.retire(entry);
    }
    for (const [key, f] of this.failures) if (now - f.retryAt > BACKOFF_MAX_MS) this.failures.delete(key);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = null;
    const all = [...this.live];
    this.entries.clear();
    await Promise.all(all.map((s) => s.close()));
  }

  /** Every process not yet closed, retired ones included. */
  private readonly live = new Set<StdioSession>();

  private start(key: string, owner: string, launch: string, descriptor: StdioTransportDescriptor): Entry {
    let handshakeDone = false;
    const listeners = new Set<SessionEvents>();
    const session = new StdioSession(descriptor, {
      callTimeoutMs: this.opts.callTimeoutMs,
      onStderr: (line) => this.opts.onStderr?.(owner, line),
      onNotification: (frame) => {
        for (const l of listeners) l.onNotification?.(frame);
      },
      onExit: () => {
        this.live.delete(session);
        for (const l of listeners) l.onClose?.();
        const current = this.entries.get(key);
        if (current?.session !== session) return; // we closed it
        this.entries.delete(key);
        if (handshakeDone) this.recordFailure(launch);
      },
    });
    const ready = session.handshake().then(
      () => {
        handshakeDone = true;
      },
      (err: unknown) => {
        this.recordFailure(launch);
        if (this.entries.get(key)?.session === session) this.entries.delete(key);
        void session.close();
        throw err;
      },
    );
    ready.catch(() => undefined);
    const entry: Entry = { key, owner, session, ready, leases: 0, listeners, lastUsed: Date.now(), retired: false };
    this.live.add(session);
    this.entries.set(key, entry);
    if (!this.reaper) {
      this.reaper = setInterval(() => this.reapIdle(), Math.max(1_000, Math.min(this.idleMs, 30_000)));
      this.reaper.unref();
    }
    return entry;
  }

  private assertNotBackingOff(launch: string): void {
    const failure = this.failures.get(launch);
    const wait = failure ? failure.retryAt - Date.now() : 0;
    if (wait > 0) {
      throw new MavioError(
        `stdio server keeps failing; next start in ${Math.ceil(wait / 1_000)} s`,
        "TRANSPORT_BACKOFF",
      );
    }
  }

  private recordFailure(launch: string): void {
    const count = (this.failures.get(launch)?.count ?? 0) + 1;
    // The first failure may be chance: try again at once.
    const delay = count === 1 ? 0 : Math.min(BACKOFF_BASE_MS * 2 ** (count - 2), BACKOFF_MAX_MS);
    this.failures.set(launch, { count, retryAt: Date.now() + delay });
  }

  private makeRoom(): void {
    if (this.entries.size < this.maxProcesses) return;
    let oldest: Entry | undefined;
    for (const e of this.entries.values()) {
      if (e.leases === 0 && (!oldest || e.lastUsed < oldest.lastUsed)) oldest = e;
    }
    if (!oldest) {
      throw new MavioError(`all ${this.maxProcesses} stdio processes are busy`, "TRANSPORT_BUSY");
    }
    this.retire(oldest);
  }

  private retire(entry: Entry): void {
    entry.retired = true;
    if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    this.closeIfUnused(entry);
  }

  private closeIfUnused(entry: Entry): void {
    if (entry.leases === 0) void entry.session.close();
  }
}

let onceCounter = 0;

function fingerprint(owner: string, d: StdioTransportDescriptor): string {
  const env = Object.entries(d.env ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256")
    .update(JSON.stringify([owner, d.command, d.args ?? [], d.cwd ?? null, env]))
    .digest("hex");
}
