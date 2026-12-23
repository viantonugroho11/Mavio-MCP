import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { attachWsGateway } from "./ws.gateway.js";

const saved = { ...process.env };
let server: Server;
const handle = vi.fn(async (f: { id: number }) => ({ jsonrpc: "2.0", id: f.id, result: "ok" }));
const rbac = {
  findByApiKey: async (k: string) => (k === "mk_good" ? { id: "svc", type: "service", workspaceId: "default" } : null),
};

beforeEach(async () => {
  delete process.env.MAVIO_AUTH_MODE;
  delete process.env.MAVIO_DEV_OPEN;
  delete process.env.MAVIO_TRUSTED_ORIGINS;
  process.env.MAVIO_ADMIN_API_KEY = "admin-key";
  server = createServer();
  attachWsGateway(server, { handle } as never, rbac as never);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
});
afterEach(async () => {
  process.env = { ...saved };
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

/** Resolves to the reply, or the HTTP status when the upgrade is refused. */
function call(headers: Record<string, string>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/mcp/ws`, { headers });
    ws.on("unexpected-response", (_r, res) => resolve(res.statusCode));
    ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })));
    ws.on("message", (m) => {
      resolve(JSON.parse(m.toString()).result);
      ws.close();
    });
    ws.on("error", reject);
  });
}

describe("WebSocket authentication", () => {
  it("refuses a missing or wrong credential", async () => {
    expect(await call({})).toBe(401);
    expect(await call({ authorization: "Bearer nope" })).toBe(401);
    expect(handle).not.toHaveBeenCalled();
  });

  it("accepts a valid key", async () => {
    expect(await call({ authorization: "Bearer mk_good" })).toBe("ok");
  });

  it("refuses other sites in single-user mode", async () => {
    process.env.MAVIO_AUTH_MODE = "single";
    expect(await call({ origin: "https://evil.example" })).toBe(403);
    expect(await call({ origin: "http://localhost:3000" })).toBe("ok");
    expect(await call({})).toBe("ok");
  });
});
