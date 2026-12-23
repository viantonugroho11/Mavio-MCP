import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { TransportManager } from "./index.js";

const servers: Server[] = [];
async function listen(handler: RequestListener): Promise<string> {
  const s = createServer(handler);
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}/`;
}
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});
const body = async (req: AsyncIterable<Buffer>): Promise<{ id?: number | string; method: string }> => {
  let text = "";
  for await (const c of req) text += c.toString();
  return JSON.parse(text);
};
const call = { jsonrpc: "2.0" as const, id: 5, method: "tools/call", params: { name: "t" } };

describe("streamable-http", () => {
  it("starts a session when the server asks for one, and skips messages before the reply", async () => {
    const seen: string[] = [];
    const url = await listen(async (req, res) => {
      if (req.method === "DELETE") return void res.end();
      const f = await body(req);
      const sid = req.headers["mcp-session-id"];
      seen.push(`${f.method} ${sid ?? "-"}`);
      if (f.method === "initialize") {
        res.setHeader("mcp-session-id", "s1").setHeader("content-type", "application/json");
        return void res.end(JSON.stringify({ jsonrpc: "2.0", id: f.id, result: {} }));
      }
      if (sid !== "s1") return void res.writeHead(400).end();
      if (f.id === undefined) return void res.writeHead(202).end();
      res.setHeader("content-type", "text/event-stream");
      res.write(`data: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress" })}\r\n\r\n`);
      res.end(`event: message\r\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: f.id, result: "ok" })}\r\n\r\n`);
    });
    const s = await new TransportManager().acquire({ type: "streamable-http", url }, { owner: "x" });
    expect(await s.send(call)).toMatchObject({ id: 5, result: "ok" });
    await s.close();
    expect(seen).toEqual(["tools/call -", "initialize -", "notifications/initialized s1", "tools/call s1"]);
  });

  it("does not start a session with a server that does not need one", async () => {
    let calls = 0;
    const url = await listen(async (req, res) => {
      calls++;
      const f = await body(req);
      res.setHeader("content-type", "application/json").end(JSON.stringify({ jsonrpc: "2.0", id: f.id, result: "ok" }));
    });
    const s = await new TransportManager().acquire({ type: "streamable-http", url }, { owner: "x" });
    expect(await s.send(call)).toMatchObject({ result: "ok" });
    expect(calls).toBe(1);
  });
});

describe("sse", () => {
  it("reports a failed connection instead of waiting forever", async () => {
    const url = await listen((_req, res) => void res.writeHead(500).end());
    await expect(new TransportManager().acquire({ type: "sse", url }, { owner: "x" })).rejects.toThrow(/sse GET 500/);
  });

  it("initializes before the first call", async () => {
    const seen: string[] = [];
    let stream: import("node:http").ServerResponse;
    const url = await listen(async (req, res) => {
      if (req.method === "GET") {
        stream = res.writeHead(200, { "content-type": "text/event-stream" });
        return void res.write("event: endpoint\ndata: /post\n\n");
      }
      const f = await body(req);
      seen.push(f.method);
      res.writeHead(202).end();
      if (f.id !== undefined) stream.write(`data: ${JSON.stringify({ jsonrpc: "2.0", id: f.id, result: f.method })}\n\n`);
    });
    const s = await new TransportManager().acquire({ type: "sse", url }, { owner: "x" });
    expect(await s.send(call)).toMatchObject({ id: 5, result: "tools/call" });
    await s.close();
    expect(seen).toEqual(["initialize", "notifications/initialized", "tools/call"]);
  });
});
