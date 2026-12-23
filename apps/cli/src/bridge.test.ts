import { afterEach, describe, expect, it } from "vitest";
import { request } from "undici";
import { startBridge, type Bridge, type BridgeOptions } from "./bridge.js";
import { bridgeEnv } from "./commands/bridge.js";

const SERVER = `
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, result } = JSON.parse(line);
  if (method === "die") process.exit(1);
  if (method === "ask") say({ id: "q", method: "sampling/createMessage" });
  if (result) say({ method: "notifications/got", params: result });
  if (method && id !== undefined) say({ id, result: { pid: process.pid, method } });
});`;

const open: Bridge[] = [];
async function bridge(over: Partial<BridgeOptions> = {}): Promise<Bridge> {
  const b = await startBridge({
    command: process.execPath, args: ["-e", SERVER], env: { PATH: process.env.PATH ?? "" }, host: "127.0.0.1", port: 0, ...over,
  });
  open.push(b);
  return b;
}
afterEach(() => Promise.all(open.splice(0).map((b) => b.close())));

async function send(b: Bridge, frame: object, headers: Record<string, string> = {}) {
  const res = await request(b.url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", ...frame }),
  });
  const text = await res.body.text();
  return { status: res.statusCode, sid: res.headers["mcp-session-id"] as string, body: text ? JSON.parse(text) : null };
}
const init = { id: 1, method: "initialize" };

describe("mavio bridge", () => {
  it("gives each session its own process", async () => {
    const b = await bridge();
    const one = await send(b, init);
    const two = await send(b, init);
    expect(one).toMatchObject({ status: 200, body: { id: 1, result: { method: "initialize" } } });
    expect(two.body.result.pid).not.toBe(one.body.result.pid);
    const again = await send(b, { id: 2, method: "tools/list" }, { "mcp-session-id": one.sid });
    expect(again.body.result).toEqual({ pid: one.body.result.pid, method: "tools/list" });
    expect((await send(b, { method: "notifications/initialized" }, { "mcp-session-id": one.sid })).status).toBe(202);
  });

  it("carries the server's own requests and the client's replies", async () => {
    const b = await bridge();
    const { sid } = await send(b, init);
    const h = { "mcp-session-id": sid };
    await send(b, { id: 2, method: "ask" }, h);
    const stream = await request(b.url, { headers: h });
    const events: string[] = [];
    stream.body.on("data", (c: Buffer) => events.push(c.toString()));
    stream.body.on("error", () => undefined);
    await expect.poll(() => events.join("")).toContain("sampling/createMessage");
    expect((await send(b, { id: "q", result: { text: "hi" } }, h)).status).toBe(202);
    await expect.poll(() => events.join("")).toContain('"params":{"text":"hi"}');
  });

  it("ends the session when the process stops or the client asks", async () => {
    const b = await bridge();
    const a = await send(b, init);
    expect((await send(b, { id: 2, method: "die" }, { "mcp-session-id": a.sid })).status).toBe(502);
    expect((await send(b, { id: 3, method: "x" }, { "mcp-session-id": a.sid })).status).toBe(404);
    const c = await send(b, init);
    await (await request(b.url, { method: "DELETE", headers: { "mcp-session-id": c.sid } })).body.dump();
    expect((await send(b, { id: 3, method: "x" }, { "mcp-session-id": c.sid })).status).toBe(404);
  });

  it("refuses web pages, foreign host names and missing tokens", async () => {
    const b = await bridge({ token: "t0k" });
    const auth = { authorization: "Bearer t0k" };
    expect((await send(b, init)).status).toBe(401);
    expect((await send(b, init, { authorization: "Bearer nope" })).status).toBe(401);
    expect((await send(b, init, { ...auth, origin: "https://evil.example" })).status).toBe(403);
    expect((await send(b, init, { ...auth, host: "evil.example" })).status).toBe(403);
    expect((await send(b, init, { ...auth, "content-type": "text/plain" })).status).toBe(415);
    expect((await send(b, init, { ...auth, origin: "http://localhost:6274" })).status).toBe(200);
    await expect(startBridge({ command: "x", args: [], env: {}, host: "0.0.0.0", port: 0 })).rejects.toThrow(/set a token/);
  });

  it("reports a command that cannot start", async () => {
    const b = await bridge({ command: "/no/such/program" });
    expect((await send(b, init)).status).toBe(502);
  });

  it("keeps Mavio's settings from the bridged server", () => {
    expect(bridgeEnv({ PATH: "/bin", GITHUB_TOKEN: "mine", MAVIO_ADMIN_API_KEY: "s", PGPASS: "s" }, new Set(["PGPASS"]))).toEqual({
      PATH: "/bin", GITHUB_TOKEN: "mine",
    });
  });
});
