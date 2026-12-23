import { request } from "undici";
import type { MCPFrame, TransportDescriptor } from "@mavio/core";
import { bearerHeaderFromAuth, MavioError } from "@mavio/core";
import type { Session, Transport } from "./index.js";
import { INITIALIZED_FRAME, initializeFrame } from "./handshake.js";

class StreamableHttpSession implements Session {
  private sessionId: string | null = null;
  private initialized = false;

  constructor(
    private readonly url: string,
    private readonly headers: Record<string, string>,
  ) {}

  async send(frame: MCPFrame): Promise<MCPFrame> {
    if (frame.method === "initialize") return this.initialize(frame);
    let res = await this.post(frame);
    // Servers that keep sessions refuse a call without one before running it.
    if (res.statusCode === 400 && !this.initialized) {
      await res.body.dump();
      await this.initialize(initializeFrame());
      const ack = await this.post(INITIALIZED_FRAME);
      await ack.body.dump();
      res = await this.post(frame);
    }
    return this.read(res, frame);
  }

  private async initialize(frame: MCPFrame): Promise<MCPFrame> {
    const res = await this.post(frame);
    const reply = await this.read(res, frame);
    const sid = res.headers["mcp-session-id"];
    this.sessionId = (Array.isArray(sid) ? sid[0] : sid) ?? null;
    this.initialized = true;
    return reply;
  }

  private post(frame: MCPFrame): ReturnType<typeof request> {
    return request(this.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...this.headers,
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
      },
      body: JSON.stringify(frame),
    });
  }

  private async read(res: Awaited<ReturnType<typeof request>>, frame: MCPFrame): Promise<MCPFrame> {
    if (res.statusCode >= 400) {
      await res.body.dump();
      throw new MavioError(`streamable-http POST ${res.statusCode}`, "TRANSPORT_HTTP_ERROR");
    }
    // Notifications are answered with 202 and no body.
    if (frame.id === undefined || frame.id === null) {
      await res.body.dump();
      return frame;
    }
    const type = String(res.headers["content-type"] ?? "");
    if (type.includes("text/event-stream")) return readReply(res.body, frame.id);
    return (await res.body.json()) as MCPFrame;
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await request(this.url, {
        method: "DELETE",
        headers: {
          "mcp-session-id": this.sessionId,
          ...this.headers,
        },
      });
    } catch {
      /* best-effort */
    }
    this.sessionId = null;
  }
}

/** The reply to `id`; progress and log messages may come before it. */
async function readReply(body: AsyncIterable<Buffer>, id: string | number): Promise<MCPFrame> {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer = (buffer + decoder.decode(chunk, { stream: true })).replaceAll("\r\n", "\n");
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const frame = parseEvent(buffer.slice(0, end));
      buffer = buffer.slice(end + 2);
      if (frame && !frame.method && frame.id === id) return frame;
    }
  }
  throw new MavioError("streamable-http: stream ended without a reply", "TRANSPORT_HTTP_ERROR");
}

function parseEvent(raw: string): MCPFrame | null {
  const data = raw
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim())
    .join("\n");
  return data ? (JSON.parse(data) as MCPFrame) : null;
}

export class StreamableHttpTransport implements Transport {
  readonly kind = "streamable-http" as const;

  async open(descriptor: TransportDescriptor): Promise<Session> {
    if (descriptor.type !== "streamable-http") {
      throw new MavioError(
        "wrong descriptor for streamable-http transport",
        "TRANSPORT_MISMATCH",
      );
    }
    const headers: Record<string, string> = {
      ...(descriptor.headers ?? {}),
      ...bearerHeaderFromAuth(descriptor.auth),
    };
    return new StreamableHttpSession(descriptor.url, headers);
  }
}
