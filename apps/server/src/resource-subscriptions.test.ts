import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRedis, type Redis } from "@mavio/cache";
import { NotFoundError } from "@mavio/core";
import { TransportManager } from "@mavio/transport";
import { ResourceSubscriptions, MAX_SUBSCRIPTIONS_PER_SESSION } from "./resource-subscriptions.js";
import { formatResourceUri, parseResourceUri, ResourcesService } from "./resources.service.js";

/** Announces a change of its file when asked by `resources/subscribe`; logs what it was asked. */
const STDIO_SERVER = `
const { appendFileSync, readFileSync, watchFile } = require("node:fs");
const [file, log] = process.argv.slice(1);
const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
  const { id, method, params } = JSON.parse(l);
  if (id === undefined) return;
  appendFileSync(log, method + "\\n");
  if (method === "resources/subscribe")
    watchFile(file, { interval: 20 }, () => out({ method: "notifications/resources/updated", params }));
  if (method === "resources/list") return out({ id, result: { resources: [{ uri: "file:///a b", name: "A" }] } });
  if (method === "resources/read") return out({ id, result: { contents: [{ uri: params.uri, text: readFileSync(file, "utf8") }] } });
  out({ id, result: {} });
});`;

let dir: string;
let http: Server;
let polled = "1";
const descriptors: Record<string, any> = {};
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "mavio-resources-"));
  // Streamable HTTP cannot announce changes here, so this one is polled.
  http = createServer(async (req, res) => {
    let text = "";
    for await (const c of req) text += String(c);
    const f = JSON.parse(text || "{}");
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: f.id, result: { contents: [{ uri: "x", text: polled }] } }));
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const metadata = { resources: { enabled: true, pollSeconds: 5 } };
  descriptors.files = {
    id: "files", workspaceId: "w", projectId: "p", approvalStatus: "approved", metadata,
    transport: { type: "stdio", command: process.execPath, args: ["-e", STDIO_SERVER, join(dir, "file"), join(dir, "log")] },
  };
  descriptors.web = { ...descriptors.files, id: "web", transport: { type: "streamable-http", url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/` } };
  descriptors.off = { ...descriptors.files, id: "off", metadata: {} };
});
afterAll(async () => {
  http.close();
  await rm(dir, { recursive: true, force: true });
});

const alice: any = { id: "alice", type: "user", scopes: [] };
const resourcesWith = (redis: any, transports: TransportManager, can: (p: any) => boolean = () => true, perUser = false) =>
  new ResourcesService(
    {
      get: async (id: string) => { if (!descriptors[id]) throw new NotFoundError(`server ${id}`); return descriptors[id]; },
      accounts: { resolve: async (id: string) => ({ id: `${id}-default`, enabled: true, label: "d", transportOverrides: {} }) },
    } as any,
    transports,
    { can: async (p: any) => ({ allowed: can(p), reason: "test" }) } as any,
    { resolveForDispatch: async () => (perUser ? { kind: "ready", injection: {} } : { kind: "skip" }) } as any,
    redis, { log: vi.fn() } as any, { preCall: () => ({ allowed: true }) } as any,
  );

describe("resource URIs", () => {
  it("survive the round trip", () => {
    for (const a of [{ serverId: "s", uri: "file:///a b/ü?x=1#y" }, { serverId: "s", accountId: "acc", uri: "db://t" }]) {
      expect(parseResourceUri(formatResourceUri(a))).toEqual(a);
    }
  });
  it.each(["file:///etc/passwd", "mavio://s/", "mavio://s/%", "mavio:///x", 5, undefined])("refuses %s", (uri) => {
    expect(() => parseResourceUri(uri)).toThrow("resources/list");
  });
});

describe("ResourcesService", () => {
  let transports: TransportManager;
  beforeEach(() => void (transports = new TransportManager()));
  afterEach(() => transports.close());

  it("lists and reads under Mavio's own URIs, for servers that offer resources", async () => {
    await writeFile(join(dir, "file"), "hello");
    const r = resourcesWith({}, transports);
    const uri = "mavio://files/file%3A%2F%2F%2Fa%20b";
    expect(await r.list([descriptors.files, descriptors.off], alice)).toMatchObject([{ uri: expect.stringContaining(encodeURIComponent("file:///a b")), name: "A" }]);
    expect(await r.read(parseResourceUri(uri), alice)).toEqual({ contents: [{ uri, text: "hello" }] });
    await expect(r.read({ serverId: "off", uri: "x" }, alice)).rejects.toMatchObject({ code: -32002 });
    await expect(r.read({ serverId: "nope", uri: "x" }, alice)).rejects.toMatchObject({ code: -32001 });
  });

  it("refuses principals without the permission, and Space apps", async () => {
    const r = resourcesWith({}, transports, () => false);
    await expect(r.read({ serverId: "files", uri: "x" }, alice)).rejects.toMatchObject({ code: -32003 });
    expect(await r.list([descriptors.files], alice)).toEqual([]);
    const app = { ...alice, scopes: ["*"], attributes: { space: { appId: "a", grantId: "g", scope: {}, effectCeiling: "read" } } };
    await expect(resourcesWith({}, transports).read({ serverId: "files", uri: "x" }, app)).rejects.toMatchObject({ code: -32003 });
  });
});

const url = process.env.TEST_REDIS_URL;
describe.skipIf(!url)("ResourceSubscriptions, two replicas on one Redis", () => {
  let redis: Redis;
  let live: Set<string>;
  let allowed: Set<string>;
  let sent: string[];
  const cleanup: Array<() => Promise<unknown>> = [];

  beforeEach(async () => {
    // A database of its own: servers in other tests would pick these watches up.
    const own = new URL(url!);
    own.pathname = "/9";
    redis = createRedis(own.toString());
    await redis.flushdb();
    live = new Set(["s1", "s2"]);
    allowed = new Set(["alice", "bob"]);
    sent = [];
    polled = "1";
    await writeFile(join(dir, "file"), randomUUID());
    await writeFile(join(dir, "log"), "");
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const fn of cleanup.splice(0).reverse()) await fn();
    await redis.flushdb();
    await redis.quit();
  });

  function replica(node: string, perUser = false) {
    const transports = new TransportManager();
    const streams = {
      has: async (sid: string) => live.has(sid),
      pushNotification: async (sid: string, f: any) => void sent.push(`${node} ${sid} ${f.params.uri}`),
    };
    const subs = new ResourceSubscriptions(redis, node, resourcesWith(redis, transports, (p) => allowed.has(p.id), perUser), streams as any);
    cleanup.push(() => transports.close(), () => subs.stop());
    /** One round, including the work it starts. */
    const round = async () => { await subs.tick(); await Promise.all((subs as any).jobs.values()); };
    return { subs, round };
  }
  /** In one step: emptying and then filling the file can be seen as two changes. */
  const change = async () => {
    await writeFile(join(dir, "next"), randomUUID());
    await rename(join(dir, "next"), join(dir, "file"));
  };
  const asked = async (method: string) => (await readFile(join(dir, "log"), "utf8")).split("\n").filter((l) => l === method).length;
  const file = { serverId: "files", uri: "file:///a b" };
  const fileUri = formatResourceUri(file);
  const bob = { ...alice, id: "bob" };

  it("watches once upstream and tells every subscriber", async () => {
    const [a, b] = [replica("A"), replica("B")];
    await a.subs.subscribe(file, alice, "s1");
    await a.round();
    await b.subs.subscribe(file, bob, "s2");
    await b.round();
    expect(await asked("resources/subscribe")).toBe(1);
    await change();
    await expect.poll(() => [...sent].sort()).toEqual([`A s1 ${fileUri}`, `A s2 ${fileUri}`]);
  });

  it("hands over to the other replica, which reports a change made in between", async () => {
    const [a, b] = [replica("A"), replica("B")];
    await a.subs.subscribe(file, alice, "s1");
    await a.round();
    await b.round();
    await a.subs.stop();
    expect(await asked("resources/unsubscribe")).toBe(1);
    await change();
    await b.round();
    expect(sent).toEqual([`B s1 ${fileUri}`]);
    sent = [];
    await change();
    await expect.poll(() => sent).toEqual([`B s1 ${fileUri}`]);
  });

  it("stops telling those who lost access, left, or unsubscribed, then stops watching", async () => {
    const a = replica("A");
    await a.subs.subscribe(file, alice, "s1");
    await a.subs.subscribe(file, bob, "s2");
    await a.round();
    allowed.delete("bob");
    await change();
    await expect.poll(() => sent).toEqual([`A s1 ${fileUri}`]);
    await a.subs.unsubscribe(file, alice, "s1");
    await a.round();
    await a.round();
    expect(await redis.keys("mavio:rsub:*")).toEqual([]);

    allowed.add("bob");
    await a.subs.subscribe(file, bob, "s2");
    live.clear();
    await a.round();
    await a.round();
    expect(await redis.keys("mavio:rsub:*")).toEqual([]);
  });

  it("polls a server that cannot announce changes, and reports only real ones", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const a = replica("A");
      await a.subs.subscribe({ serverId: "web", uri: "x" }, alice, "s1");
      await a.round();
      const reads = vi.spyOn((a.subs as any).resources, "fetch");
      const poll = async (n: number) => {
        await vi.advanceTimersByTimeAsync(5_000);
        await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(n));
        await reads.mock.results[n - 1]!.value;
      };
      await poll(1);
      expect(sent).toEqual([]);
      polled = "2";
      await expect.poll(async () => { await vi.advanceTimersByTimeAsync(5_000); return sent; }).toEqual(["A s1 mavio://web/x"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps apart principals whose own credential decides what they see", async () => {
    const a = replica("A", true);
    await a.subs.subscribe(file, alice, "s1");
    await a.subs.subscribe(file, bob, "s2");
    expect(Object.keys(await redis.hgetall("mavio:rsub:watches"))).toHaveLength(2);
  });

  it("limits the number of subscriptions and needs a session", async () => {
    const a = replica("A");
    await expect(a.subs.subscribe(file, alice, undefined)).rejects.toMatchObject({ code: -32600 });
    await redis.sadd("mavio:rsub:session:s1", ...Array.from({ length: MAX_SUBSCRIPTIONS_PER_SESSION }, (_, i) => `w${i}`));
    await expect(a.subs.subscribe(file, alice, "s1")).rejects.toThrow("at most");
  });
});
