import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "kysely";
import { createDb } from "@mavio/registry";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Two real server processes sharing Postgres and Redis (ADR-027 item 3).
 * Runs only with TEST_POSTGRES_URL and TEST_REDIS_URL, against dist/main.js, so
 * build first. It creates its own database and drops only that one.
 */
const pgUrl = process.env.TEST_POSTGRES_URL;
const redisUrl = process.env.TEST_REDIS_URL;

interface Replica {
  url: string;
  proc: ChildProcess;
  log: () => string;
}

const freePort = async (): Promise<number> => {
  const s = createServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise((r) => s.close(r));
  return port;
};

describe.skipIf(!pgUrl || !redisUrl)("two replicas", () => {
  const run = randomUUID().slice(0, 8);
  const dbName = `mavio_cluster_test_${run}`;
  // Unique ids: Redis is shared with other tests, and caches are keyed by server id.
  const open = `open-${run}`;
  const keyed = `keyed-${run}`;
  const adminKey = `mk_${randomBytes(24).toString("hex")}`;
  const admin = { authorization: `Bearer ${adminKey}`, "content-type": "application/json" };
  const vaultKey = randomBytes(32).toString("base64");
  let dir: string;
  let backend: Server;
  let seen: IncomingHttpHeaders[] = [];
  let slowStarted: () => void = () => undefined;
  let a: Replica;
  let b: Replica;

  const start = async (): Promise<Replica> => {
    const port = await freePort();
    let log = "";
    const proc = spawn(process.execPath, [fileURLToPath(new URL("../dist/main.js", import.meta.url))], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        MAVIO_HTTP_PORT: String(port),
        MAVIO_CONFIG_PATH: join(dir, "mavio.config.yaml"),
        MAVIO_ADMIN_API_KEY: adminKey,
        MAVIO_REGION: run,
        MAVIO_VAULT_KEYRING: `v1:${vaultKey}`,
      },
    });
    proc.stdout.on("data", (c) => (log += c));
    proc.stderr.on("data", (c) => (log += c));
    const url = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 150; i++) {
      if (proc.exitCode !== null) break;
      if (await fetch(`${url}/readyz`).then((r) => r.ok, () => false)) return { url, proc, log: () => log };
      await new Promise((r) => setTimeout(r, 200));
    }
    proc.kill("SIGKILL");
    throw new Error(`server did not start:\n${log}`);
  };

  const api = async (r: Replica, method: string, path: string, body?: unknown): Promise<any> => {
    const res = await fetch(`${r.url}${path}`, { method, headers: admin, body: body ? JSON.stringify(body) : undefined });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.json().catch(() => null);
  };
  const rpc = (r: Replica, method: string, params: unknown, sid?: string): Promise<Response> =>
    fetch(`${r.url}/mcp`, {
      method: "POST",
      headers: { ...admin, ...(sid ? { "mcp-session-id": sid } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const call = (r: Replica, name: string, sid?: string): Promise<Response> =>
    rpc(r, "tools/call", { name, arguments: {} }, sid);
  const initialize = async (r: Replica): Promise<string> => {
    const res = await rpc(r, "initialize", {});
    return res.headers.get("mcp-session-id")!;
  };

  beforeAll(async () => {
    backend = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/openapi.json") {
        return res.end(
          JSON.stringify({
            openapi: "3.0.0",
            servers: [{ url: "/v1" }],
            paths: { "/fast": { get: { operationId: "fast" } }, "/slow": { get: { operationId: "slow" } }, "/fail": { get: { operationId: "fail" } } },
          }),
        );
      }
      seen.push(req.headers);
      if (req.url === "/v1/slow") {
        slowStarted();
        return setTimeout(() => res.end('{"from":"slow"}'), 1_500);
      }
      if (req.url === "/v1/fail") return res.writeHead(500).end('{"from":"fail"}');
      return res.end('{"from":"fast"}');
    });
    await new Promise<void>((r) => backend.listen(0, "127.0.0.1", r));
    const spec = `http://127.0.0.1:${(backend.address() as AddressInfo).port}/v1/openapi.json`;

    const root = createDb(pgUrl!);
    await sql`CREATE DATABASE ${sql.id(dbName)}`.execute(root);
    await root.destroy();
    const dbUrl = new URL(pgUrl!);
    dbUrl.pathname = `/${dbName}`;
    dir = await mkdtemp(join(tmpdir(), "mavio-cluster-"));
    await writeFile(
      join(dir, "mavio.config.yaml"),
      `version: 1\nmavio: {}\ndatabase: { url: "${dbUrl}" }\ncache: { url: "${redisUrl}" }\nauth: {}\n`,
    );
    [a, b] = await Promise.all([start(), start()]);

    const target = { workspaceId: "default", projectId: "sandbox", url: spec };
    await api(a, "POST", "/api/imports/openapi", { id: open, ...target });
    await api(a, "POST", "/api/imports/openapi", { id: keyed, ...target, userCredential: { header: "X-Team-Code", scheme: "" } });
    await api(a, "POST", `/api/imports/${open}/approve`);
    await api(a, "POST", `/api/imports/${keyed}/approve`);
  }, 60_000);

  afterAll(async () => {
    a?.proc.kill("SIGKILL");
    b?.proc.kill("SIGKILL");
    await new Promise((r) => (backend ? backend.close(r) : r(null)));
    if (dir) await rm(dir, { recursive: true, force: true });
    const root = createDb(pgUrl!);
    await sql`DROP DATABASE IF EXISTS ${sql.id(dbName)} WITH (FORCE)`.execute(root);
    await root.destroy();
  }, 30_000);

  it("sends the caller's own key to the backend and keeps it out of traces", async () => {
    const refused = (await (await call(b, `${keyed}.fast`)).json()) as { error?: { code: number } };
    expect(refused.error?.code).toBe(-32021);

    await api(a, "PUT", `/api/servers/${keyed}/credential`, { key: "s3cret-value" });
    seen = [];
    expect(JSON.stringify(await (await call(b, `${keyed}.fast`)).json())).toContain("fast");
    expect(seen).toHaveLength(1);
    expect(seen[0]!["x-team-code"]).toBe("s3cret-value");

    // Failed calls are always traced; the write is asynchronous.
    await call(b, `${keyed}.fail`);
    const traces = async (): Promise<string> => JSON.stringify(await api(a, "GET", `/api/traces?server=${keyed}`));
    await expect.poll(traces, { timeout: 5_000 }).toContain('"x-team-code":"[REDACTED]"');
    expect(await traces()).not.toContain("s3cret-value");
  });

  it("serves a session created on the other replica", async () => {
    const sid = await initialize(a);
    const res = await call(b, `${open}.fast`, sid);
    expect(res.ok).toBe(true);
    expect(await res.text()).toContain("fast");
  });

  it("sends a resource update to a stream on the other replica", async () => {
    const watched = `files-${run}`;
    const file = join(dir, "watched.txt");
    await writeFile(file, "one");
    const server = `
      const fs = require("node:fs");
      const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
      require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
        const { id, method, params } = JSON.parse(l);
        if (id === undefined) return;
        if (method === "resources/subscribe")
          fs.watchFile(process.argv[1], { interval: 50 }, () => out({ method: "notifications/resources/updated", params }));
        if (method === "resources/list") return out({ id, result: { resources: [{ uri: "file://w", name: "w" }] } });
        if (method === "resources/read") return out({ id, result: { contents: [{ uri: params.uri, text: fs.readFileSync(process.argv[1], "utf8") }] } });
        out({ id, result: {} });
      });`;
    await api(a, "POST", "/api/servers", {
      id: watched, workspaceId: "default", projectId: "sandbox", name: watched, version: "1", sourceType: "native",
      transport: { type: "stdio", command: process.execPath, args: ["-e", server, file] },
    });
    const sid = await initialize(a);
    const json = async (r: Replica, method: string, params: unknown): Promise<any> => (await rpc(r, method, params, sid)).json();
    expect((await json(a, "resources/list", {})).result.resources).toEqual([]);
    await api(a, "PUT", `/api/servers/${watched}/resources`, { enabled: true });
    const [{ uri }] = (await json(b, "resources/list", {})).result.resources;
    expect(await json(a, "resources/subscribe", { uri })).toMatchObject({ result: {} });

    const abort = new AbortController();
    const stream = await fetch(`${b.url}/mcp`, { headers: { ...admin, "mcp-session-id": sid }, signal: abort.signal });
    let text = "";
    void (async () => {
      for await (const chunk of stream.body!) text += Buffer.from(chunk).toString();
    })().catch(() => undefined);
    await writeFile(file, "two");
    await expect.poll(() => text, { timeout: 15_000 }).toContain("notifications/resources/updated");
    expect(text).toContain(uri);
    abort.abort();
    expect((await json(b, "resources/read", { uri })).result.contents[0].text).toBe("two");
  }, 30_000);

  it("lets the client retry on the survivor when a replica dies mid-call", async () => {
    const sid = await initialize(a);
    const started = new Promise<void>((r) => (slowStarted = r));
    const inFlight = call(a, `${open}.slow`, sid).then((r) => r.text());
    const failed = expect(inFlight).rejects.toThrow();
    await started;
    a.proc.kill("SIGKILL");
    await failed;

    const retry = await call(b, `${open}.slow`, sid);
    expect(retry.ok).toBe(true);
    expect(await retry.text()).toContain("slow");

    // The survivor also takes over the push stream.
    const abort = new AbortController();
    const stream = await fetch(`${b.url}/mcp`, { headers: { ...admin, "mcp-session-id": sid }, signal: abort.signal });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    abort.abort();
  });
});
