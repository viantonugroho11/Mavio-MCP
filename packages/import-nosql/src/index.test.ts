import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeNosqlClient,
  connectRedis,
  dispatchKafka,
  dispatchMongo,
  dispatchRedis,
  importRedis,
  safeMongoFilter,
} from "./index.js";

describe("safeMongoFilter", () => {
  it("allows scalar equality only", () => {
    expect(safeMongoFilter(undefined)).toEqual({});
    expect(safeMongoFilter({ a: 1, b: null, c: "x" })).toEqual({ a: 1, b: null, c: "x" });
    for (const bad of [{ $where: "1" }, { "a.b": 1 }, { a: { $gt: "" } }, { a: [1] }, [], "x"]) {
      expect(() => safeMongoFilter(bad)).toThrow();
    }
  });
});

describe("allowlists reject before any connection is made", () => {
  it("mongodb", async () => {
    const client = { db: () => { throw new Error("connected"); } } as never;
    await expect(
      dispatchMongo(client, { type: "mongodb", uri: "", allowedCollections: ["a"] }, { store: "mongodb", kind: "find", collection: "b" }, {}),
    ).rejects.toThrow(/not in allowlist/);
  });
  it("kafka", async () => {
    await expect(
      dispatchKafka(["127.0.0.1:1"], ["a"], { store: "kafka", kind: "read_topic" }, { topic: "b" }),
    ).rejects.toThrow(/not in allowlist/);
  });
});

/** Uses its own key prefix and deletes only those keys. */
const url = process.env.TEST_REDIS_URL;
describe.skipIf(!url)("redis against a real server", () => {
  const prefix = `mavio-test:${randomUUID()}`;
  let client: Awaited<ReturnType<typeof connectRedis>>;
  beforeAll(async () => {
    client = await connectRedis(url!, 2000);
    await client.set(`${prefix}:s`, "v");
    await client.hset(`${prefix}:h`, "f", "1");
    await client.rpush(`${prefix}:l`, "a", "b");
  });
  afterAll(async () => {
    await client.del(`${prefix}:s`, `${prefix}:h`, `${prefix}:l`);
    await closeNosqlClient(client);
  });

  it("imports, then reads each type and scans", async () => {
    expect((await importRedis({ url: url! })).tools.map((t) => t.name)).toEqual(["redis_get", "redis_scan"]);
    const get = (k: string) => dispatchRedis(client, { store: "redis", kind: "get" }, { key: `${prefix}:${k}` });
    expect(await get("s")).toMatchObject({ type: "string", value: "v" });
    expect(await get("h")).toMatchObject({ type: "hash", value: { f: "1" } });
    expect(await get("l")).toMatchObject({ type: "list", value: ["a", "b"] });
    expect(await get("none")).toMatchObject({ type: "none", value: null });
    const scan = (await dispatchRedis(client, { store: "redis", kind: "scan" }, { pattern: `${prefix}:*` })) as { keys: string[] };
    expect(scan.keys.sort()).toEqual([`${prefix}:h`, `${prefix}:l`, `${prefix}:s`]);
  });
});
