import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { MemoryStreamableSessionStore } from "@mavio/transport";
import { StreamableHttpSessionRegistry } from "./streamable-http.session-registry.js";

/** In-process stand-in for Redis pub/sub, shared by every replica. */
function bus() {
  const subscribers: EventEmitter[] = [];
  return () => {
    const sub = Object.assign(new EventEmitter(), {
      psubscribe: async () => void subscribers.push(sub),
      punsubscribe: async () => undefined,
    });
    const pub = {
      publish: async (channel: string, message: string) => {
        for (const s of subscribers) s.emit("pmessage", "mavio:push:*", channel, message);
      },
    };
    return [pub as never, sub as never] as const;
  };
}

const stream = () => ({ write: vi.fn(), end: vi.fn() });

describe("sessions shared by two replicas", () => {
  it("delivers a push to the replica holding the stream, even if its init hook ran before setPubSub", async () => {
    const store = new MemoryStreamableSessionStore();
    const connect = bus();
    const [a, b] = [new StreamableHttpSessionRegistry(undefined, store), new StreamableHttpSessionRegistry(undefined, store)];
    for (const r of [a, b]) {
      r.onModuleInit();
      r.setPubSub(...connect());
    }
    const sid = await a.create();
    const res = stream();
    await b.attachPushStream(sid, res as never);
    await a.pushNotification(sid, { jsonrpc: "2.0", method: "notifications/x" });
    expect(res.write).toHaveBeenCalledTimes(1);
    expect(res.write.mock.calls[0]![0]).toContain("notifications/x");
    a.onModuleDestroy();
    b.onModuleDestroy();
  });

  it("keeps the session alive for other replicas on shutdown", async () => {
    const store = new MemoryStreamableSessionStore();
    const [a, b] = [new StreamableHttpSessionRegistry(undefined, store), new StreamableHttpSessionRegistry(undefined, store)];
    const sid = await a.create();
    const res = stream();
    await a.attachPushStream(sid, res as never);
    a.onModuleDestroy();
    expect(res.end).toHaveBeenCalled();
    expect(await b.has(sid)).toBe(true);
  });
});
