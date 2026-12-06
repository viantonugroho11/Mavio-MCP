import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { mkdir, readdir, readFile, stat, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { Agent, request } from "undici";
import { assertUrlAllowed, BuiltinGuardError, isBlockedAddress, resolveInsideRoot } from "./guards.js";

export interface BuiltinToolsConfig {
  http_fetch?: { enabled: boolean; allowHosts: string[]; maxBytes: number; timeoutMs: number };
  file_read?: { enabled: boolean; root: string; maxBytes: number };
  file_write?: { enabled: boolean; root: string; maxBytes: number };
  time?: { enabled: boolean };
}

export interface BuiltinToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint?: boolean };
}

export interface BuiltinResult {
  result: unknown;
  isError: boolean;
}

export const BUILTIN_SERVER_ID = "mavio-builtin";
const MAX_REDIRECTS = 5;

const READ = { readOnlyHint: true, destructiveHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false };

const DEFINITIONS: Record<keyof BuiltinToolsConfig, BuiltinToolDefinition> = {
  http_fetch: {
    name: "http_fetch",
    description: "Fetch a URL with GET or HEAD and return status, headers and the body as text. Only hosts on the allow-list are reachable.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "http or https URL" },
        method: { type: "string", enum: ["GET", "HEAD"], default: "GET" },
        headers: { type: "object", additionalProperties: { type: "string" } },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { ...READ, openWorldHint: true },
  },
  file_read: {
    name: "file_read",
    description: "Read a text file, or list a folder, inside the Mavio files folder.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Path relative to the files folder; '.' lists the top folder" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  file_write: {
    name: "file_write",
    description: "Create or replace a text file inside the Mavio files folder. Folders are created as needed.",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path relative to the files folder" },
        content: { type: "string" },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  time: {
    name: "time",
    description: "Current time as ISO 8601, optionally shown in an IANA time zone such as Asia/Jakarta.",
    inputSchema: {
      type: "object",
      properties: { timeZone: { type: "string" } },
      additionalProperties: false,
    },
    annotations: READ,
  },
};

/** Tools that are switched on, in a stable order. */
export function enabledBuiltinTools(config: BuiltinToolsConfig): BuiltinToolDefinition[] {
  return (Object.keys(DEFINITIONS) as Array<keyof BuiltinToolsConfig>)
    .filter((name) => config[name]?.enabled)
    .map((name) => DEFINITIONS[name]);
}

export async function callBuiltinTool(
  config: BuiltinToolsConfig,
  name: string,
  args: Record<string, unknown>,
): Promise<BuiltinResult> {
  try {
    switch (name) {
      case "http_fetch":
        if (config.http_fetch?.enabled) return ok(await httpFetch(config.http_fetch, args));
        break;
      case "file_read":
        if (config.file_read?.enabled) return ok(await fileRead(config.file_read, args));
        break;
      case "file_write":
        if (config.file_write?.enabled) return ok(await fileWrite(config.file_write, args));
        break;
      case "time":
        if (config.time?.enabled) return ok(currentTime(args));
        break;
    }
    return { result: { error: `built-in tool ${name} is not enabled` }, isError: true };
  } catch (err) {
    if (err instanceof BuiltinGuardError || err instanceof ArgumentError) {
      return { result: { error: err.message }, isError: true };
    }
    throw err;
  }
}

class ArgumentError extends Error {}

function ok(result: unknown): BuiltinResult {
  return { result, isError: false };
}

function stringArg(args: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = args[key];
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string") throw new ArgumentError(`argument ${key} must be a string`);
  return v;
}

/** Connections only go to public addresses, checked after DNS so rebinding cannot reach the network inside. */
const publicOnlyAgent = new Agent({
  connect: {
    lookup(hostname, options, callback) {
      dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
        if (err) return callback(err, "", 0);
        const list = addresses as LookupAddress[];
        const bad = list.find((a) => isBlockedAddress(a.address));
        if (bad || list.length === 0) {
          return callback(new BuiltinGuardError(`${hostname} resolves to a private or reserved address`), "", 0);
        }
        if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
        callback(null, list[0]!.address, list[0]!.family);
      });
    },
  },
});

async function httpFetch(
  cfg: NonNullable<BuiltinToolsConfig["http_fetch"]>,
  args: Record<string, unknown>,
): Promise<unknown> {
  const method = (stringArg(args, "method", false) ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") throw new ArgumentError("method must be GET or HEAD");
  const headers = (args.headers ?? {}) as Record<string, unknown>;
  if (typeof headers !== "object" || headers === null) throw new ArgumentError("headers must be an object");
  const sendHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v !== "string") throw new ArgumentError(`header ${k} must be a string`);
    if (/^(host|cookie|authorization|proxy-)/i.test(k)) continue;
    sendHeaders[k] = v;
  }

  let url = assertUrlAllowed(stringArg(args, "url")!, cfg.allowHosts);
  for (let hop = 0; ; hop++) {
    const res = await request(url, {
      method,
      headers: sendHeaders,
      dispatcher: publicOnlyAgent,
      maxRedirections: 0,
      headersTimeout: cfg.timeoutMs,
      bodyTimeout: cfg.timeoutMs,
    });
    const location = res.headers.location;
    if (res.statusCode >= 300 && res.statusCode < 400 && typeof location === "string") {
      await res.body.dump();
      if (hop >= MAX_REDIRECTS) throw new BuiltinGuardError("too many redirects");
      url = assertUrlAllowed(new URL(location, url).toString(), cfg.allowHosts);
      continue;
    }
    const { text, truncated } = await readCapped(res.body, cfg.maxBytes);
    return {
      url: url.toString(),
      status: res.statusCode,
      headers: pickHeaders(res.headers),
      body: method === "HEAD" ? "" : text,
      truncated,
    };
  }
}

async function readCapped(body: AsyncIterable<Buffer>, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    if (size + chunk.length > maxBytes) {
      chunks.push(chunk.subarray(0, maxBytes - size));
      (body as unknown as { destroy?: () => void }).destroy?.();
      return { text: Buffer.concat(chunks).toString("utf8"), truncated: true };
    }
    chunks.push(chunk);
    size += chunk.length;
  }
  return { text: Buffer.concat(chunks).toString("utf8"), truncated: false };
}

function pickHeaders(h: Record<string, string | string[] | undefined>): Record<string, string> {
  const keep = ["content-type", "content-length", "last-modified", "etag", "cache-control"];
  const out: Record<string, string> = {};
  for (const k of keep) {
    const v = h[k];
    if (v !== undefined) out[k] = Array.isArray(v) ? v.join(", ") : v;
  }
  return out;
}

async function fileRead(
  cfg: NonNullable<BuiltinToolsConfig["file_read"]>,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rel = stringArg(args, "path")!;
  const full = await resolveInsideRoot(cfg.root, rel);
  const info = await stat(full).catch(() => null);
  if (!info) throw new ArgumentError(`no file or folder at ${rel}`);
  if (info.isDirectory()) {
    const entries = await readdir(full, { withFileTypes: true });
    return {
      path: rel,
      entries: entries
        .filter((e) => e.isFile() || e.isDirectory())
        .map((e) => ({ name: e.name, type: e.isDirectory() ? "folder" : "file" })),
    };
  }
  if (info.size > cfg.maxBytes) throw new ArgumentError(`file is ${info.size} bytes, over the ${cfg.maxBytes} byte limit`);
  return { path: rel, size: info.size, content: await readFile(full, "utf8") };
}

async function fileWrite(
  cfg: NonNullable<BuiltinToolsConfig["file_write"]>,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rel = stringArg(args, "path")!;
  const content = stringArg(args, "content")!;
  const bytes = Buffer.byteLength(content, "utf8");
  if (bytes > cfg.maxBytes) throw new ArgumentError(`content is ${bytes} bytes, over the ${cfg.maxBytes} byte limit`);
  const full = await resolveInsideRoot(cfg.root, rel);
  const existing = await stat(full).catch(() => null);
  if (existing?.isDirectory()) throw new ArgumentError(`${rel} is a folder`);
  await mkdir(path.dirname(full), { recursive: true });
  const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
  await rename(tmp, full);
  return { path: rel, size: bytes, replaced: Boolean(existing) };
}

function currentTime(args: Record<string, unknown>): unknown {
  const now = new Date();
  const timeZone = stringArg(args, "timeZone", false);
  if (!timeZone) return { iso: now.toISOString(), timeZone: "UTC" };
  let local: string;
  try {
    local = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      dateStyle: "short",
      timeStyle: "long",
      hourCycle: "h23",
    }).format(now);
  } catch {
    throw new ArgumentError(`unknown time zone ${timeZone}`);
  }
  return { iso: now.toISOString(), timeZone, local };
}
