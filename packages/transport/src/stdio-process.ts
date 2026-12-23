import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { MCPFrame } from "@mavio/core";
import { MavioError } from "@mavio/core";

const MAX_LINE_CHARS = 64 * 1024 * 1024;
const STDERR_LINE_CHARS = 1_000;
const STDIN_GRACE_MS = 500;
const TERM_GRACE_MS = 2_000;

export interface StdioProcessOptions {
  command: string;
  args?: string[];
  cwd?: string;
  /** The complete environment; nothing is added to it. */
  env: Record<string, string>;
  onFrame: (frame: MCPFrame) => void;
  /** Called once, when the process can no longer be used. */
  onExit: (reason: Error) => void;
  onStderr?: (line: string) => void;
}

/** Groups to kill if this process exits without closing them. */
const liveGroups = new Set<number>();
let exitHookInstalled = false;

/** One child process speaking newline-delimited JSON-RPC. */
export class StdioProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly group = process.platform !== "win32";
  private readonly exited: Promise<void>;
  private dead = false;

  constructor(private readonly opts: StdioProcessOptions) {
    this.child = spawn(opts.command, opts.args ?? [], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
      // `npx` starts the real server as a grandchild: signal the whole group.
      detached: this.group,
      windowsHide: true,
    });
    const pid = this.child.pid;
    if (this.group && pid !== undefined) {
      installExitHook();
      liveGroups.add(pid);
    }
    this.exited = new Promise((resolve) => {
      this.child.once("close", () => {
        if (pid !== undefined) liveGroups.delete(pid);
        resolve();
      });
    });
    this.child.once("exit", (code, signal) =>
      this.fail(new MavioError(`stdio server exited (${signal ?? `code ${code}`})`, "TRANSPORT_CLOSED")),
    );
    this.child.once("error", (err) =>
      this.fail(new MavioError(`stdio server could not start: ${err.message}`, "TRANSPORT_SPAWN")),
    );
    // A write to a child that closed its stdin emits here; unhandled, it would end this process.
    this.child.stdin.on("error", (err) =>
      this.fail(new MavioError(`stdio server stopped reading: ${err.message}`, "TRANSPORT_CLOSED")),
    );
    splitLines(this.child.stdout, MAX_LINE_CHARS, (line) => this.onLine(line), () => {
      this.fail(new MavioError("stdio server sent a line that is too long", "TRANSPORT_CLOSED"));
      void this.close();
    });
    // Always read stderr: a full pipe would block the child.
    let overflow = false;
    splitLines(this.child.stderr, MAX_LINE_CHARS, (line) => {
      if (line && !overflow) opts.onStderr?.(line.slice(0, STDERR_LINE_CHARS));
    }, () => { overflow = true; });
  }

  get alive(): boolean {
    return !this.dead;
  }

  write(frame: MCPFrame): void {
    if (this.dead) throw new MavioError("stdio session already closed", "TRANSPORT_CLOSED");
    this.child.stdin.write(`${JSON.stringify(frame)}\n`);
  }

  /** Close stdin, then SIGTERM, then SIGKILL, as the MCP spec asks. */
  async close(): Promise<void> {
    this.fail(new MavioError("stdio session closed", "TRANSPORT_CLOSED"));
    if (this.child.pid === undefined) return;
    this.child.stdin.end();
    if (await this.waitForExit(STDIN_GRACE_MS)) return;
    this.signal("SIGTERM");
    if (await this.waitForExit(TERM_GRACE_MS)) return;
    this.signal("SIGKILL");
    await this.waitForExit(TERM_GRACE_MS);
  }

  private signal(sig: NodeJS.Signals): void {
    try {
      if (this.group) process.kill(-this.child.pid!, sig);
      else this.child.kill(sig);
    } catch {
      // already gone
    }
  }

  private async waitForExit(ms: number): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const done = await Promise.race([this.exited.then(() => true as const), timeout]);
    clearTimeout(timer);
    return done;
  }

  private onLine(line: string): void {
    const text = line.trim();
    if (!text || this.dead) return;
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return; // some servers print banners on stdout
    }
    if (frame && typeof frame === "object" && !Array.isArray(frame)) this.opts.onFrame(frame as MCPFrame);
  }

  private fail(reason: Error): void {
    if (this.dead) return;
    this.dead = true;
    this.opts.onExit(reason);
  }
}

function splitLines(
  stream: NodeJS.ReadableStream,
  maxChars: number,
  onLine: (line: string) => void,
  onOverflow: () => void,
): void {
  const decoder = new StringDecoder("utf8");
  // Chunks are joined once per line, so a large result does not cost quadratic time.
  let parts: string[] = [];
  let size = 0;
  let stopped = false;
  stream.on("data", (chunk: Buffer) => {
    if (stopped) return;
    const text = decoder.write(chunk);
    let from = 0;
    for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", from)) {
      parts.push(text.slice(from, nl));
      from = nl + 1;
      const line = parts.join("");
      parts = [];
      size = 0;
      onLine(line);
    }
    parts.push(text.slice(from));
    size += text.length - from;
    if (size > maxChars) {
      stopped = true;
      parts = [];
      onOverflow();
    }
  });
}

function installExitHook(): void {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once("exit", () => {
    for (const pid of liveGroups) {
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // already gone
      }
    }
  });
}
