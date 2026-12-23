import { afterEach, describe, expect, it } from "vitest";
import type { StdioTransportDescriptor } from "@mavio/core";
import { StdioPool, StdioTransport, stdioChildEnv, type StdioPoolOptions } from "./index.js";

/** Refuses calls before `initialize`, as strict servers do. */
const SERVER = `
let ready = false, count = 0;
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") return say({ id, result: {} });
  if (method === "notifications/initialized") { ready = true; return; }
  if (id === undefined || !method) return;
  if (!ready) return say({ id, error: { code: -32600, message: "not initialized" } });
  const args = params?.arguments ?? {};
  if (args.exit) process.exit(3);
  if (args.hang) return;
  if (args.stderr) require("node:fs").writeSync(2, "x".repeat(300000) + "\\n");
  if (args.ask) say({ id: 1, method: "ping" });
  if (args.notify) say({ method: "notifications/resources/updated", params: { uri: "a://b" } });
  setTimeout(() => say({ id, result: { pid: process.pid, count: ++count, echo: args.echo, env: args.env && (process.env[args.env] ?? null) } }), args.delay ?? 0);
});`;

const server = (over: Partial<StdioTransportDescriptor> = {}): StdioTransportDescriptor => ({
  type: "stdio",
  command: process.execPath,
  args: ["-e", SERVER],
  ...over,
});

const pools: StdioPool[] = [];
function pool(opts: StdioPoolOptions = {}): StdioPool {
  const p = new StdioPool(opts);
  pools.push(p);
  return p;
}
afterEach(async () => {
  await Promise.all(pools.splice(0).map((p) => p.close()));
  delete process.env.MAVIO_ADMIN_API_KEY;
});

interface Result { pid: number; count: number; echo?: unknown; env?: string | null }
async function call(p: StdioPool, args: Record<string, unknown> = {}, scope?: string, d = server()): Promise<Result> {
  const s = await p.lease(d, { owner: "srv", scope });
  try {
    const reply = await s.send({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "t", arguments: args } });
    if (reply.error) throw new Error(reply.error.message);
    expect(reply.id).toBe(7);
    return reply.result as Result;
  } finally {
    await s.close();
  }
}
const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

describe("stdioChildEnv", () => {
  it("passes what a program needs, listed names and the server's own env, and nothing else", () => {
    const env = stdioChildEnv(
      { TOKEN: "own" },
      { PATH: "/bin", LC_ALL: "C", MAVIO_ADMIN_API_KEY: "secret", DATABASE_URL: "secret", HTTPS_PROXY: "p", MAVIO_STDIO_INHERIT_ENV: " HTTPS_PROXY ," },
    );
    expect(env).toEqual({ PATH: "/bin", LC_ALL: "C", HTTPS_PROXY: "p", TOKEN: "own" });
  });

  it("keeps the admin key from a running server", async () => {
    process.env.MAVIO_ADMIN_API_KEY = "secret";
    expect((await call(pool(), { env: "MAVIO_ADMIN_API_KEY" })).env).toBeNull();
    expect((await call(pool(), { env: "MINE" }, undefined, server({ env: { MINE: "1" } }))).env).toBe("1");
  });
});

describe("StdioPool", () => {
  it("keeps one process per session and never shares it", async () => {
    const p = pool();
    const a1 = await call(p, {}, "a");
    const a2 = await call(p, {}, "a");
    const b = await call(p, {}, "b");
    expect(a2).toMatchObject({ pid: a1.pid, count: 2 });
    expect(b.pid).not.toBe(a1.pid);
  });

  it("uses a new process for each call without a session, and stops it", async () => {
    const p = pool();
    const one = await call(p);
    const two = await call(p);
    expect(two.pid).not.toBe(one.pid);
    expect(p.size).toBe(0);
    await expect.poll(() => isAlive(one.pid), { timeout: 5_000 }).toBe(false);
  });

  it("shares one process in shared mode, but not across credentials", async () => {
    const p = pool();
    const shared = (token: string): StdioTransportDescriptor => server({ mode: "shared", env: { TOKEN: token } });
    const [a, b, other] = await Promise.all([
      call(p, { echo: "a", delay: 60 }, "s1", shared("x")),
      call(p, { echo: "b" }, "s2", shared("x")),
      call(p, {}, "s1", shared("y")),
    ]);
    expect(b.pid).toBe(a.pid);
    expect([a.echo, b.echo]).toEqual(["a", "b"]); // same caller id, answered out of order
    expect(other.pid).not.toBe(a.pid);
  });

  it("answers the server's own requests and passes on its notifications", async () => {
    const seen: string[] = [];
    const p = pool();
    const listening = await p.lease(server(), { owner: "srv", scope: "a", onNotification: (f) => seen.push(f.method!), onClose: () => seen.push("closed") });
    // The server's ping has an id that matches our pending call.
    expect((await call(p, { ask: true, notify: true, echo: "real" }, "a")).echo).toBe("real");
    expect(seen).toEqual(["notifications/resources/updated"]);
    await call(p, { exit: true }, "a").catch(() => undefined);
    expect(seen).toEqual(["notifications/resources/updated", "closed"]);
    await listening.close();
  });

  it("does not block when the server writes a lot to stderr", async () => {
    const lines: string[] = [];
    await call(pool({ onStderr: (_o, l) => lines.push(l) }), { stderr: true }, "a");
    await expect.poll(() => lines.length).toBe(1);
    expect(lines[0]).toHaveLength(1_000);
  });

  it("fails the call when the process dies, then starts again, then backs off", async () => {
    const p = pool();
    await expect(call(p, { exit: true }, "a")).rejects.toThrow(/exited \(code 3\)/);
    await expect(call(p, { exit: true }, "a")).rejects.toThrow(/exited/);
    await expect(call(p, {}, "a")).rejects.toThrow(/keeps failing; next start in/);
    p.retireOwner("srv"); // settings changed: try at once
    expect((await call(p, {}, "a")).count).toBe(1);
  });

  it("reports a command that does not exist", async () => {
    await expect(call(pool(), {}, "a", server({ command: "/no/such/program" }))).rejects.toThrow(/could not start/);
  });

  it("replaces a process that did not answer in time", async () => {
    const p = pool({ callTimeoutMs: 400 });
    const first = await call(p, {}, "a");
    await expect(call(p, { hang: true }, "a")).rejects.toThrow(/did not answer within 400 ms/);
    expect((await call(p, {}, "a")).pid).not.toBe(first.pid);
  });

  it("stops idle processes and makes room for new ones", async () => {
    const p = pool({ maxProcesses: 1, idleMs: 60_000 });
    const a = await call(p, {}, "a");
    await call(p, {}, "b");
    expect(p.size).toBe(1);
    await expect.poll(() => isAlive(a.pid), { timeout: 5_000 }).toBe(false);
    const held = await p.lease(server(), { owner: "srv", scope: "b" });
    p.reapIdle(Date.now() + 120_000);
    expect(p.size).toBe(1); // in use
    await expect(call(p, {}, "c")).rejects.toThrow(/all 1 stdio processes are busy/);
    await held.close();
    p.reapIdle(Date.now() + 120_000);
    expect(p.size).toBe(0);
  });

  it("lets a call in flight finish when its server is retired", async () => {
    const p = pool();
    const running = call(p, { delay: 200, echo: "done" }, "a");
    await new Promise((r) => setTimeout(r, 100));
    p.retireOwner("srv");
    expect((await running).echo).toBe("done");
    expect(p.size).toBe(0);
  });
});

describe("StdioTransport", () => {
  it("survives a server that closes its stdin", async () => {
    const s = await new StdioTransport().open(server({ args: ["-e", "require('fs').closeSync(0); setTimeout(() => {}, 5000)"] }));
    await new Promise((r) => setTimeout(r, 300));
    await expect(s.send({ jsonrpc: "2.0", id: 1, method: "x" })).rejects.toThrow(/stopped reading|exited/);
    await s.close();
  });
});
