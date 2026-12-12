import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { Agent, request } from "undici";
import { assertUrlAllowed, BuiltinGuardError, isBlockedAddress, resolveInsideRoot } from "./guards.js";

export interface BuiltinToolsConfig {
  http_fetch?: { enabled: boolean; allowHosts: string[]; maxBytes: number; timeoutMs: number };
  file_read?: { enabled: boolean; root: string; maxBytes: number };
  file_write?: { enabled: boolean; root: string; maxBytes: number };
  time?: { enabled: boolean };
  files?: { enabled: boolean; root: string; maxBytes: number };
  jots?: { enabled: boolean; root: string; maxBytes: number };
  spaces?: { enabled: boolean; root: string; maxBytes: number };
  browser?: { enabled: boolean; allowHosts: string[]; maxBytes: number; timeoutMs: number };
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

const DEFINITIONS: Record<Exclude<keyof BuiltinToolsConfig, "files" | "jots" | "spaces" | "browser">, BuiltinToolDefinition> = {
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

/** Files-folder tools, switched on together by `files.enabled`. */
const FILES_DEFINITIONS: BuiltinToolDefinition[] = [
  {
    name: "mavio_files_list",
    description: "List the entries of a folder inside the files root. Use '.' for the top folder.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Folder relative to the files root" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: "mavio_files_stat",
    description: "Size, type and modification time of a file or folder inside the files root.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: "mavio_files_read",
    description: "Read a text file inside the files root.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: "mavio_files_write",
    description: "Create or replace a text file inside the files root. Folders are created as needed.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  {
    name: "mavio_files_delete",
    description: "Delete one file inside the files root. Folders are not deleted.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" } },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
];

const FILES_TOOL_NAMES = new Set(FILES_DEFINITIONS.map((t) => t.name));

/**
 * Artifacts (static sites at /j/<name>/) and Sites (sites at /s/<name>/) share one shape:
 * a folder per site under a root, with deploy / update / list / delete tools.
 */
const SITE_KINDS = {
  jots: { one: "artifact", many: "artifacts", route: "j" },
  spaces: { one: "site", many: "sites", route: "s" },
} as const;
type SiteKind = keyof typeof SITE_KINDS;

function siteDefinitions(kind: SiteKind): BuiltinToolDefinition[] {
  const { one, many } = SITE_KINDS[kind];
  const nameProp = { type: "string", description: `Lower-case ${one} name: a-z, 0-9, hyphen; 1-64 chars` };
  const filesProp = {
    type: "object",
    description: `Map of relative path to text content. Must include index.html.`,
    additionalProperties: { type: "string" },
  };
  return [
    {
      name: `mavio_deploy_${one}`,
      description: `Create or replace a ${one} with the given files. The ${one} is served at /${SITE_KINDS[kind].route}/<name>/.`,
      inputSchema: { type: "object", properties: { name: nameProp, files: filesProp }, required: ["name", "files"], additionalProperties: false },
      annotations: WRITE,
    },
    {
      name: `mavio_update_${one}`,
      description: `Add or replace files in an existing ${one}. Files not listed are kept.`,
      inputSchema: { type: "object", properties: { name: nameProp, files: filesProp }, required: ["name", "files"], additionalProperties: false },
      annotations: WRITE,
    },
    {
      name: `mavio_list_${many}`,
      description: `List the ${many} that exist.`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: READ,
    },
    {
      name: `mavio_list_${one}_files`,
      description: `List the files inside one ${one}.`,
      inputSchema: { type: "object", properties: { name: nameProp }, required: ["name"], additionalProperties: false },
      annotations: READ,
    },
    {
      name: `mavio_delete_${one}`,
      description: `Delete one ${one} and all its files.`,
      inputSchema: { type: "object", properties: { name: nameProp }, required: ["name"], additionalProperties: false },
      annotations: { readOnlyHint: false, destructiveHint: true },
    },
  ];
}

const SITE_DEFINITIONS: Record<SiteKind, BuiltinToolDefinition[]> = {
  jots: siteDefinitions("jots"),
  spaces: siteDefinitions("spaces"),
};
const SITE_TOOL_KIND = new Map<string, SiteKind>();
for (const kind of Object.keys(SITE_DEFINITIONS) as SiteKind[]) {
  for (const t of SITE_DEFINITIONS[kind]) SITE_TOOL_KIND.set(t.name, kind);
}

/**
 * Fetch-only browser: pages are downloaded and kept per tab. No JavaScript runs,
 * so single-page apps render as empty shells. Tabs live in process memory.
 */
const BROWSER_DEFINITIONS: BuiltinToolDefinition[] = [
  {
    name: "mavio_browser_navigate",
    description: "Fetch a page into a tab. Only hosts on the allow-list are reachable. JavaScript is not run.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "http or https URL" },
        tab: { type: "string", description: "Tab name, default 'default'" },
      },
      required: ["url"],
      additionalProperties: false,
    },
    annotations: { ...READ, openWorldHint: true },
  },
  {
    name: "mavio_browser_read_text",
    description: "Visible text of a fetched tab, with tags, scripts and styles removed.",
    inputSchema: {
      type: "object",
      properties: { tab: { type: "string", description: "Tab name, default 'default'" } },
      additionalProperties: false,
    },
    annotations: READ,
  },
  {
    name: "mavio_browser_tabs",
    description: "List the tabs that hold a fetched page.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
];

const BROWSER_TOOL_NAMES = new Set(BROWSER_DEFINITIONS.map((t) => t.name));
const BROWSER_MAX_TABS = 20;
const browserTabs = new Map<string, { url: string; status: number; html: string; fetchedAt: string }>();

/** Tools that are switched on, in a stable order. */
export function enabledBuiltinTools(config: BuiltinToolsConfig): BuiltinToolDefinition[] {
  const core = (Object.keys(DEFINITIONS) as Array<Exclude<keyof BuiltinToolsConfig, "files" | "jots" | "spaces" | "browser">>)
    .filter((name) => config[name]?.enabled)
    .map((name) => DEFINITIONS[name]);
  const files = config.files?.enabled ? FILES_DEFINITIONS : [];
  const sites = (Object.keys(SITE_KINDS) as SiteKind[])
    .filter((kind) => config[kind]?.enabled)
    .flatMap((kind) => SITE_DEFINITIONS[kind]);
  const browser = config.browser?.enabled ? BROWSER_DEFINITIONS : [];
  return [...core, ...files, ...sites, ...browser];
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
      default: {
        if (FILES_TOOL_NAMES.has(name) && config.files?.enabled) {
          return ok(await filesTool(config.files, name, args));
        }
        const kind = SITE_TOOL_KIND.get(name);
        const siteCfg = kind ? config[kind] : undefined;
        if (kind && siteCfg?.enabled) return ok(await siteTool(siteCfg, kind, name, args));
        if (BROWSER_TOOL_NAMES.has(name) && config.browser?.enabled) {
          return ok(await browserTool(config.browser, name, args));
        }
        break;
      }
    }
    return { result: { error: `built-in tool ${name} is not enabled` }, isError: true };
  } catch (err) {
    if (err instanceof BuiltinGuardError || err instanceof ArgumentError) {
      return { result: { error: err.message }, isError: true };
    }
    throw err;
  }
}

async function browserTool(
  cfg: NonNullable<BuiltinToolsConfig["browser"]>,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const tab = stringArg(args, "tab", false) ?? "default";
  switch (name) {
    case "mavio_browser_navigate": {
      const url = stringArg(args, "url")!;
      const page = (await httpFetch(cfg, { url })) as { url: string; status: number; headers: Record<string, string>; body: string };
      const type = page.headers["content-type"] ?? "";
      if (!/html|text/i.test(type)) throw new ArgumentError(`page is ${type || "unknown type"}, only html or text is read`);
      browserTabs.delete(tab);
      browserTabs.set(tab, { url: page.url, status: page.status, html: page.body, fetchedAt: new Date().toISOString() });
      while (browserTabs.size > BROWSER_MAX_TABS) browserTabs.delete(browserTabs.keys().next().value as string);
      return { tab, url: page.url, status: page.status, title: htmlTitle(page.body) };
    }
    case "mavio_browser_read_text": {
      const page = browserTabs.get(tab);
      if (!page) throw new ArgumentError(`no tab named ${tab}; call mavio_browser_navigate first`);
      const text = htmlToText(page.html);
      const truncated = text.length > cfg.maxBytes;
      return { tab, url: page.url, text: truncated ? text.slice(0, cfg.maxBytes) : text, truncated };
    }
    case "mavio_browser_tabs":
      return {
        tabs: [...browserTabs.entries()].map(([name, p]) => ({ tab: name, url: p.url, status: p.status, fetchedAt: p.fetchedAt })),
      };
    default:
      throw new ArgumentError(`unknown browser tool ${name}`);
  }
}

function htmlTitle(html: string): string | undefined {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return m ? decodeEntities(m[1]!).trim() : undefined;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function htmlToText(html: string): string {
  const stripped = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(stripped).replace(/\s+/g, " ").trim();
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

async function filesTool(
  cfg: NonNullable<BuiltinToolsConfig["files"]>,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const rel = stringArg(args, "path")!;
  const full = await resolveInsideRoot(cfg.root, rel);

  switch (name) {
    case "mavio_files_list": {
      const info = await stat(full).catch(() => null);
      if (!info) throw new ArgumentError(`no folder at ${rel}`);
      if (!info.isDirectory()) throw new ArgumentError(`${rel} is not a folder`);
      const entries = await readdir(full, { withFileTypes: true });
      return {
        path: rel,
        entries: entries
          .filter((e) => e.isFile() || e.isDirectory())
          .map((e) => ({ name: e.name, type: e.isDirectory() ? "folder" : "file" })),
      };
    }
    case "mavio_files_stat": {
      const info = await stat(full).catch(() => null);
      if (!info) throw new ArgumentError(`no file or folder at ${rel}`);
      return {
        path: rel,
        type: info.isDirectory() ? "folder" : "file",
        size: info.size,
        modifiedAt: info.mtime.toISOString(),
      };
    }
    case "mavio_files_read": {
      const info = await stat(full).catch(() => null);
      if (!info) throw new ArgumentError(`no file at ${rel}`);
      if (info.isDirectory()) throw new ArgumentError(`${rel} is a folder`);
      if (info.size > cfg.maxBytes) throw new ArgumentError(`file is ${info.size} bytes, over the ${cfg.maxBytes} byte limit`);
      return { path: rel, size: info.size, content: await readFile(full, "utf8") };
    }
    case "mavio_files_write": {
      const content = stringArg(args, "content")!;
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > cfg.maxBytes) throw new ArgumentError(`content is ${bytes} bytes, over the ${cfg.maxBytes} byte limit`);
      const existing = await stat(full).catch(() => null);
      if (existing?.isDirectory()) throw new ArgumentError(`${rel} is a folder`);
      await mkdir(path.dirname(full), { recursive: true });
      const tmp = `${full}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(tmp, content, { encoding: "utf8", mode: 0o600 });
      await rename(tmp, full);
      return { path: rel, size: bytes, replaced: Boolean(existing) };
    }
    case "mavio_files_delete": {
      const info = await stat(full).catch(() => null);
      if (!info) throw new ArgumentError(`no file at ${rel}`);
      if (info.isDirectory()) throw new ArgumentError(`${rel} is a folder; folders are not deleted`);
      await unlink(full);
      return { path: rel, deleted: true };
    }
    default:
      throw new ArgumentError(`unknown files tool ${name}`);
  }
}

const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

function siteName(args: Record<string, unknown>): string {
  const name = stringArg(args, "name")!;
  if (!SITE_NAME.test(name)) throw new ArgumentError("name must be 1-64 chars: a-z, 0-9, hyphen, not starting or ending with hyphen");
  return name;
}

/** Validates the files map and returns the total byte size. Paths are checked again when written. */
function siteFiles(args: Record<string, unknown>, maxBytes: number): Array<{ rel: string; content: string }> {
  const files = args.files;
  if (typeof files !== "object" || files === null || Array.isArray(files)) throw new ArgumentError("files must be an object of path to text");
  const entries = Object.entries(files as Record<string, unknown>).map(([rel, content]) => {
    if (typeof content !== "string") throw new ArgumentError(`file ${rel} must be a string`);
    return { rel, content };
  });
  let total = 0;
  for (const e of entries) total += Buffer.byteLength(e.content, "utf8");
  if (total > maxBytes) throw new ArgumentError(`files total ${total} bytes, over the ${maxBytes} byte limit`);
  return entries;
}

async function writeSiteFiles(siteDir: string, entries: Array<{ rel: string; content: string }>): Promise<void> {
  for (const { rel, content } of entries) {
    if (rel.includes("\\")) throw new ArgumentError(`path ${rel} must use forward slashes`);
    const target = path.join(siteDir, rel);
    if (!target.startsWith(siteDir + path.sep)) throw new ArgumentError(`path ${rel} leaves the site folder`);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, { encoding: "utf8", mode: 0o600 });
  }
}

async function listFilesRecursive(dir: string, prefix = ""): Promise<Array<{ path: string; size: number }>> {
  const out: Array<{ path: string; size: number }> = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFilesRecursive(path.join(dir, e.name), rel)));
    else if (e.isFile()) out.push({ path: rel, size: (await stat(path.join(dir, e.name))).size });
  }
  return out;
}

async function siteTool(
  cfg: NonNullable<BuiltinToolsConfig["jots"]>,
  kind: SiteKind,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const { one, many } = SITE_KINDS[kind];
  await mkdir(cfg.root, { recursive: true, mode: 0o700 });
  if (name === `mavio_list_${many}`) {
    const entries = await readdir(cfg.root, { withFileTypes: true }).catch(() => []);
    return { [many]: entries.filter((e) => e.isDirectory()).map((e) => e.name).sort() };
  }

  const site = siteName(args);
  const siteDir = await resolveInsideRoot(cfg.root, site);
  const existing = await stat(siteDir).catch(() => null);

  switch (name) {
    case `mavio_deploy_${one}`: {
      const entries = siteFiles(args, cfg.maxBytes);
      if (!entries.some((e) => e.rel === "index.html")) throw new ArgumentError("files must include index.html");
      if (existing) await rm(siteDir, { recursive: true, force: true });
      await mkdir(siteDir, { recursive: true, mode: 0o700 });
      await writeSiteFiles(siteDir, entries);
      return { name: site, files: entries.length, replaced: Boolean(existing), url: `/${SITE_KINDS[kind].route}/${site}/` };
    }
    case `mavio_update_${one}`: {
      if (!existing?.isDirectory()) throw new ArgumentError(`no ${one} named ${site}`);
      const entries = siteFiles(args, cfg.maxBytes);
      await writeSiteFiles(siteDir, entries);
      return { name: site, updated: entries.length };
    }
    case `mavio_list_${one}_files`: {
      if (!existing?.isDirectory()) throw new ArgumentError(`no ${one} named ${site}`);
      return { name: site, files: await listFilesRecursive(siteDir) };
    }
    case `mavio_delete_${one}`: {
      if (!existing?.isDirectory()) throw new ArgumentError(`no ${one} named ${site}`);
      await rm(siteDir, { recursive: true, force: true });
      return { name: site, deleted: true };
    }
    default:
      throw new ArgumentError(`unknown ${one} tool ${name}`);
  }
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
