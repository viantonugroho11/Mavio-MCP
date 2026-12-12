import { randomUUID } from "node:crypto";
import { MongoClient, type Document } from "mongodb";
import { Redis } from "ioredis";
import { Kafka, logLevel } from "kafkajs";
import type { ToolDefinition } from "@mavio/core";
import { MavioError } from "@mavio/core";

/*
 * Read-only importers for document, key-value and streaming stores.
 * Each one exposes a fixed set of MCP tools; nothing here writes to the target.
 */

export interface MongoDescriptor {
  type: "mongodb";
  uri: string;
  database?: string;
  allowedCollections?: string[];
}

export interface RedisDescriptor {
  type: "redis";
  url: string;
}

export interface KafkaDescriptor {
  type: "kafka";
  brokers: string[];
  allowedTopics?: string[];
}

export type NosqlMeta =
  | { store: "mongodb"; kind: "find" | "count"; collection: string }
  | { store: "redis"; kind: "get" | "scan" }
  | { store: "kafka"; kind: "list_topics" | "read_topic" };

const MAX_ROWS = 500;

// ---------- MongoDB ----------

export async function importMongo(input: {
  uri: string;
  database?: string;
  allowedCollections?: string[];
}): Promise<{ serverName: string; tools: ToolDefinition[] }> {
  const client = new MongoClient(input.uri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db(input.database);
    const dbName = db.databaseName;
    const all = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    const allowed = input.allowedCollections ?? all;
    const tools: ToolDefinition[] = [];
    for (const name of all.filter((n) => allowed.includes(n))) {
      tools.push(buildFindTool(dbName, name));
      tools.push(buildCountTool(dbName, name));
    }
    return { serverName: `mongodb:${dbName}`, tools };
  } finally {
    await client.close().catch(() => undefined);
  }
}

function filterSchema(): Record<string, unknown> {
  return {
    type: "object",
    description: "Equality filter on top-level fields. Keys starting with $ are rejected.",
    additionalProperties: true,
  };
}

function buildFindTool(dbName: string, collection: string): ToolDefinition {
  return {
    name: `find_${collection}`,
    description: `Find documents in ${dbName}.${collection}`,
    inputSchema: {
      type: "object",
      properties: {
        filter: filterSchema(),
        limit: { type: "integer", minimum: 1, maximum: MAX_ROWS, default: 50 },
        skip: { type: "integer", minimum: 0, default: 0 },
      },
      required: [],
      additionalProperties: false,
      "x-mavio-nosql": { store: "mongodb", kind: "find", collection } satisfies NosqlMeta,
    },
  };
}

function buildCountTool(dbName: string, collection: string): ToolDefinition {
  return {
    name: `count_${collection}`,
    description: `Count documents in ${dbName}.${collection}`,
    inputSchema: {
      type: "object",
      properties: { filter: filterSchema() },
      required: [],
      additionalProperties: false,
      "x-mavio-nosql": { store: "mongodb", kind: "count", collection } satisfies NosqlMeta,
    },
  };
}

/** Rejects operator keys so a filter can only do equality matches. */
export function safeMongoFilter(input: unknown): Document {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new MavioError("filter must be an object", "NOSQL_BAD_FILTER");
  }
  const out: Document = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k.startsWith("$") || k.includes(".")) {
      throw new MavioError(`filter key not allowed: ${k}`, "NOSQL_BAD_FILTER");
    }
    if (v !== null && typeof v === "object") {
      throw new MavioError(`filter value for ${k} must be a scalar`, "NOSQL_BAD_FILTER");
    }
    out[k] = v;
  }
  return out;
}

export async function dispatchMongo(
  client: MongoClient,
  descriptor: MongoDescriptor,
  meta: Extract<NosqlMeta, { store: "mongodb" }>,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (descriptor.allowedCollections && !descriptor.allowedCollections.includes(meta.collection)) {
    throw new MavioError(`collection ${meta.collection} not in allowlist`, "NOSQL_COLLECTION_DENIED");
  }
  const col = client.db(descriptor.database).collection(meta.collection);
  const filter = safeMongoFilter(args.filter);
  if (meta.kind === "count") {
    return { count: await col.countDocuments(filter) };
  }
  const limit = Math.min(MAX_ROWS, Math.max(1, Number(args.limit ?? 50)));
  const skip = Math.max(0, Number(args.skip ?? 0));
  const rows = await col.find(filter).skip(skip).limit(limit).toArray();
  return { rows, count: rows.length, limit, skip };
}

// ---------- Redis ----------

export async function importRedis(input: { url: string }): Promise<{ serverName: string; tools: ToolDefinition[] }> {
  const client = new Redis(input.url, { lazyConnect: true, connectTimeout: 5000, maxRetriesPerRequest: 1 });
  try {
    await client.connect();
    await client.ping();
  } finally {
    client.disconnect();
  }
  const tools: ToolDefinition[] = [
    {
      name: "redis_get",
      description: "Read one key. Returns its value by type (string, hash, list, set, zset).",
      inputSchema: {
        type: "object",
        properties: { key: { type: "string", description: "exact key name" } },
        required: ["key"],
        additionalProperties: false,
        "x-mavio-nosql": { store: "redis", kind: "get" } satisfies NosqlMeta,
      },
    },
    {
      name: "redis_scan",
      description: "List keys matching a glob pattern (SCAN, never KEYS).",
      inputSchema: {
        type: "object",
        properties: {
          pattern: { type: "string", default: "*" },
          count: { type: "integer", minimum: 1, maximum: MAX_ROWS, default: 100 },
        },
        required: [],
        additionalProperties: false,
        "x-mavio-nosql": { store: "redis", kind: "scan" } satisfies NosqlMeta,
      },
    },
  ];
  return { serverName: "redis", tools };
}

export async function dispatchRedis(
  client: Redis,
  meta: Extract<NosqlMeta, { store: "redis" }>,
  args: Record<string, unknown>,
): Promise<unknown> {
  if (meta.kind === "scan") {
    const pattern = String(args.pattern ?? "*");
    const want = Math.min(MAX_ROWS, Math.max(1, Number(args.count ?? 100)));
    const keys: string[] = [];
    let cursor = "0";
    // SCAN may return empty pages; loop until the cursor wraps or enough keys.
    do {
      const [next, page] = await client.scan(cursor, "MATCH", pattern, "COUNT", want);
      keys.push(...page);
      cursor = next;
    } while (cursor !== "0" && keys.length < want);
    return { keys: keys.slice(0, want) };
  }
  const key = String(args.key ?? "");
  if (!key) throw new MavioError("key is required", "NOSQL_BAD_ARGS");
  const type = await client.type(key);
  switch (type) {
    case "none":
      return { key, type, value: null };
    case "string":
      return { key, type, value: await client.get(key) };
    case "hash":
      return { key, type, value: await client.hgetall(key) };
    case "list":
      return { key, type, value: await client.lrange(key, 0, MAX_ROWS - 1) };
    case "set":
      return { key, type, value: await client.srandmember(key, MAX_ROWS) };
    case "zset":
      return { key, type, value: await client.zrange(key, 0, MAX_ROWS - 1, "WITHSCORES") };
    default:
      return { key, type, value: null, note: "type not supported for read" };
  }
}

// ---------- Kafka ----------

function kafkaClient(brokers: string[]): Kafka {
  return new Kafka({
    clientId: "mavio-import",
    brokers,
    connectionTimeout: 5000,
    logLevel: logLevel.NOTHING,
  });
}

export async function importKafka(input: {
  brokers: string[];
  allowedTopics?: string[];
}): Promise<{ serverName: string; tools: ToolDefinition[] }> {
  const admin = kafkaClient(input.brokers).admin();
  let topics: string[];
  try {
    await admin.connect();
    topics = await admin.listTopics();
  } finally {
    await admin.disconnect().catch(() => undefined);
  }
  const allowed = input.allowedTopics ?? topics;
  const visible = topics.filter((t) => allowed.includes(t) && !t.startsWith("__"));
  const tools: ToolDefinition[] = [
    {
      name: "kafka_list_topics",
      description: "List topics the server may read.",
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
        "x-mavio-nosql": { store: "kafka", kind: "list_topics" } satisfies NosqlMeta,
      },
    },
    {
      name: "kafka_read_topic",
      description: `Read the first N messages of a topic from the beginning. Topics: ${visible.join(", ") || "(none)"}`,
      inputSchema: {
        type: "object",
        properties: {
          topic: { type: "string", enum: visible.length ? visible : undefined },
          limit: { type: "integer", minimum: 1, maximum: 100, default: 10 },
          timeoutMs: { type: "integer", minimum: 500, maximum: 15000, default: 5000 },
        },
        required: ["topic"],
        additionalProperties: false,
        "x-mavio-nosql": { store: "kafka", kind: "read_topic" } satisfies NosqlMeta,
      },
    },
  ];
  return { serverName: "kafka", tools };
}

export async function dispatchKafka(
  brokers: string[],
  allowedTopics: string[] | undefined,
  meta: Extract<NosqlMeta, { store: "kafka" }>,
  args: Record<string, unknown>,
): Promise<unknown> {
  const kafka = kafkaClient(brokers);
  if (meta.kind === "list_topics") {
    const admin = kafka.admin();
    try {
      await admin.connect();
      const all = await admin.listTopics();
      return { topics: all.filter((t) => !t.startsWith("__") && (!allowedTopics || allowedTopics.includes(t))) };
    } finally {
      await admin.disconnect().catch(() => undefined);
    }
  }
  const topic = String(args.topic ?? "");
  if (allowedTopics && !allowedTopics.includes(topic)) {
    throw new MavioError(`topic ${topic} not in allowlist`, "NOSQL_TOPIC_DENIED");
  }
  const limit = Math.min(100, Math.max(1, Number(args.limit ?? 10)));
  const timeoutMs = Math.min(15000, Math.max(500, Number(args.timeoutMs ?? 5000)));
  // Fresh group per call: nothing is committed, so repeated reads see the same head.
  const consumer = kafka.consumer({ groupId: `mavio-read-${randomUUID()}` });
  const messages: Array<{ partition: number; offset: string; timestamp: string; value: string | null }> = [];
  try {
    await consumer.connect();
    await consumer.subscribe({ topic, fromBeginning: true });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, timeoutMs);
      consumer
        .run({
          autoCommit: false,
          eachMessage: async ({ partition, message }) => {
            messages.push({
              partition,
              offset: message.offset,
              timestamp: message.timestamp,
              value: message.value ? message.value.toString("utf8") : null,
            });
            if (messages.length >= limit) {
              clearTimeout(timer);
              resolve();
            }
          },
        })
        .catch(reject);
    });
  } finally {
    await consumer.disconnect().catch(() => undefined);
  }
  return { topic, messages, count: messages.length, limit };
}

/** Connectivity probe for health checks. Throws when the store is unreachable. */
export async function pingNosql(
  t: MongoDescriptor | RedisDescriptor | KafkaDescriptor,
  timeoutMs: number,
): Promise<void> {
  if (t.type === "mongodb") {
    const client = new MongoClient(t.uri, { serverSelectionTimeoutMS: timeoutMs });
    try {
      await client.connect();
      await client.db("admin").command({ ping: 1 });
    } finally {
      await client.close().catch(() => undefined);
    }
    return;
  }
  if (t.type === "redis") {
    const client = new Redis(t.url, { lazyConnect: true, connectTimeout: timeoutMs, maxRetriesPerRequest: 0 });
    try {
      await client.connect();
      await client.ping();
    } finally {
      client.disconnect();
    }
    return;
  }
  const admin = kafkaClient(t.brokers).admin();
  try {
    await admin.connect();
    await admin.listTopics();
  } finally {
    await admin.disconnect().catch(() => undefined);
  }
}

export type NosqlClient = MongoClient | Redis;

export async function connectMongo(uri: string, timeoutMs: number): Promise<MongoClient> {
  const c = new MongoClient(uri, { serverSelectionTimeoutMS: timeoutMs, maxPoolSize: 4 });
  await c.connect();
  return c;
}

export async function connectRedis(url: string, timeoutMs: number): Promise<Redis> {
  const c = new Redis(url, { lazyConnect: true, connectTimeout: timeoutMs, maxRetriesPerRequest: 2 });
  await c.connect();
  return c;
}

export async function closeNosqlClient(c: NosqlClient): Promise<void> {
  if (c instanceof MongoClient) await c.close();
  else await c.quit();
}
