import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { MCPFrame } from "@mavio/core";
import { StdioProcess } from "@mavio/transport";

const MAX_BODY_BYTES = 10 * 1024 * 1024;
const MAX_SESSIONS = 20;
const MAX_WAITING_MESSAGES = 100;
const IDLE_MS = 30 * 60_000;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export interface BridgeOptions {
  command: string;
  args: string[];
  env: Record<string, string>;
  host: string;
  port: number;
  token?: string;
  onStderr?: (line: string) => void;
}

export interface Bridge {
  url: string;
  close(): Promise<void>;
}

interface BridgeSession {
  process: StdioProcess;
  pending: Map<string | number, (reply: MCPFrame | null) => void>;
  stream: ServerResponse | null;
  waiting: string[];
  lastUsed: number;
}

export const isLoopback = (host: string): boolean => LOOPBACK.has(host.toLowerCase());

/**
 * Serves one stdio MCP server as Streamable HTTP (ADR-026). Each client session
 * gets its own process, and messages pass through unchanged.
 */
export async function startBridge(opts: BridgeOptions): Promise<Bridge> {
  const local = isLoopback(opts.host);
  if (!local && !opts.token) {
    throw new Error(`listening on ${opts.host} lets other machines run this server: set a token first`);
  }
  const sessions = new Map<string, BridgeSession>();

  const end = (id: string): void => {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    for (const settle of s.pending.values()) settle(null);
    s.pending.clear();
    s.stream?.end();
    void s.process.close();
  };

  const start = (): string => {
    const id = randomUUID();
    const session: BridgeSession = {
      pending: new Map(),
      stream: null,
      waiting: [],
      lastUsed: Date.now(),
      process: new StdioProcess({
        command: opts.command,
        args: opts.args,
        env: opts.env,
        onStderr: opts.onStderr,
        onFrame: (frame) => {
          const settle = !frame.method && frame.id != null ? session.pending.get(frame.id) : undefined;
          if (settle) {
            session.pending.delete(frame.id!);
            settle(frame);
            return;
          }
          const event = `event: message\ndata: ${JSON.stringify(frame)}\n\n`;
          if (session.stream) session.stream.write(event);
          else if (session.waiting.push(event) > MAX_WAITING_MESSAGES) session.waiting.shift();
        },
        onExit: (reason) => {
          opts.onStderr?.(reason.message);
          end(id);
        },
      }),
    };
    sessions.set(id, session);
    return id;
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (new URL(req.url ?? "/", "http://bridge").pathname !== "/mcp") return fail(res, 404, "use /mcp");
    // Any web page can send requests to this computer; browsers always name the page's origin.
    const origin = req.headers.origin;
    if (origin !== undefined && !isLoopback(hostOf(origin))) return fail(res, 403, "origin not allowed");
    // A foreign name that resolves to 127.0.0.1 (DNS rebinding).
    if (local && !isLoopback(hostOf(`http://${req.headers.host ?? ""}`))) return fail(res, 403, "host not allowed");
    if (opts.token && !sameToken(req.headers.authorization, `Bearer ${opts.token}`)) {
      res.setHeader("www-authenticate", "Bearer");
      return fail(res, 401, "missing or wrong token");
    }

    const header = req.headers["mcp-session-id"];
    const sessionId = Array.isArray(header) ? header[0] : header;
    const session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && !session) return fail(res, 404, "unknown session");
    if (session) session.lastUsed = Date.now();

    if (req.method === "POST") return post(req, res, session);
    if (req.method !== "GET" && req.method !== "DELETE") return fail(res, 405, "method not allowed");
    if (!session) return fail(res, 400, "mcp-session-id is required");
    if (req.method === "DELETE") {
      end(sessionId!);
      res.writeHead(200).end();
      return;
    }
    session.stream?.end();
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.flushHeaders();
    for (const event of session.waiting.splice(0)) res.write(event);
    session.stream = res;
    res.on("close", () => {
      if (session.stream === res) session.stream = null;
    });
  };

  const post = async (req: IncomingMessage, res: ServerResponse, existing?: BridgeSession): Promise<void> => {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) {
      return fail(res, 415, "content-type must be application/json");
    }
    const text = await readBody(req);
    if (text === null) return fail(res, 413, "request too large");
    let frame: MCPFrame;
    try {
      frame = JSON.parse(text) as MCPFrame;
    } catch {
      return fail(res, 400, "body is not JSON");
    }
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) return fail(res, 400, "send one JSON-RPC message");

    let session = existing;
    if (!session) {
      if (frame.method !== "initialize") return fail(res, 400, "mcp-session-id is required");
      if (sessions.size >= MAX_SESSIONS) return fail(res, 503, "too many sessions");
      const id = start();
      session = sessions.get(id)!;
      res.setHeader("mcp-session-id", id);
    }
    const current = session;
    if (!current.process.alive) return fail(res, 502, "the server process has stopped");
    // Notifications and replies to the server's own requests have no answer.
    if (!frame.method || frame.id === undefined || frame.id === null) {
      current.process.write(frame);
      res.writeHead(202).end();
      return;
    }
    const id = frame.id;
    if (current.pending.has(id)) return fail(res, 400, "a request with this id is still running");
    const reply = await new Promise<MCPFrame | null>((resolve) => {
      current.pending.set(id, resolve);
      res.on("close", () => {
        current.pending.delete(id);
        resolve(null);
      });
      current.process.write(frame);
    });
    current.lastUsed = Date.now();
    if (res.destroyed) return;
    if (!reply) return fail(res, 502, "the server process has stopped");
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) res.destroy();
      else fail(res, 500, err instanceof Error ? err.message : "error");
    });
  });
  await listen(server, opts.port, opts.host);

  const reaper = setInterval(() => {
    for (const [id, s] of sessions) {
      if (!s.stream && s.pending.size === 0 && Date.now() - s.lastUsed > IDLE_MS) end(id);
    }
  }, 60_000);
  reaper.unref();

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : opts.port;
  return {
    url: `http://${opts.host.includes(":") && !opts.host.startsWith("[") ? `[${opts.host}]` : opts.host}:${port}/mcp`,
    close: async () => {
      clearInterval(reaper);
      const processes = [...sessions.values()].map((s) => s.process);
      for (const id of sessions.keys()) end(id);
      server.closeAllConnections();
      await Promise.all([
        ...processes.map((p) => p.close()),
        new Promise<void>((resolve) => server.close(() => resolve())),
      ]);
    },
  };
}

function fail(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }));
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

function sameToken(given: string | undefined, expected: string): boolean {
  const hash = (s: string): Buffer => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(given ?? ""), hash(expected));
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host.replace(/^\[|\]$/g, ""), () => {
      server.off("error", reject);
      resolve();
    });
  });
}
