import { readFile } from "node:fs/promises";
import { request } from "undici";
import { parse as parseYaml } from "yaml";
import type { ToolDefinition } from "@mavio/core";
import { MavioError } from "@mavio/core";

export interface OpenApiBlueprint {
  serverName: string;
  serverVersion: string;
  baseUrl: string;
  tools: ToolDefinition[];
}

interface OpenApiDoc {
  openapi?: string;
  swagger?: string;
  info?: { title?: string; version?: string };
  servers?: Array<{ url: string }>;
  paths?: Record<string, OpenApiPathItem>;
  components?: Record<string, unknown>;
}

interface OpenApiPathItem {
  /** Shared by every operation on the path. */
  parameters?: Array<OpenApiParameter | Reference>;
  [method: string]: unknown;
}

interface Reference {
  $ref: string;
}

interface OpenApiOperation {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: Array<OpenApiParameter | Reference>;
  requestBody?: OpenApiRequestBody | Reference;
  responses?: Record<string, OpenApiRequestBody | Reference>;
}

interface OpenApiRequestBody {
  content?: Record<string, { schema?: unknown }>;
}

interface OpenApiParameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  schema?: Record<string, unknown>;
  description?: string;
}

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);

export async function loadOpenApi(source: { url?: string; path?: string }): Promise<OpenApiDoc> {
  let raw: string;
  if (source.url) {
    const res = await request(source.url);
    if (res.statusCode >= 400) {
      throw new MavioError(`fetch openapi ${res.statusCode}`, "IMPORT_FETCH_FAILED");
    }
    raw = await res.body.text();
  } else if (source.path) {
    raw = await readFile(source.path, "utf8");
  } else {
    throw new MavioError("openapi source requires url or path", "IMPORT_INVALID_SOURCE");
  }
  const trimmed = raw.trimStart();
  return trimmed.startsWith("{") ? (JSON.parse(raw) as OpenApiDoc) : (parseYaml(raw) as OpenApiDoc);
}

export function buildBlueprint(
  doc: OpenApiDoc,
  fallbackBaseUrl?: string,
  /** Where the document came from. Relative server URLs resolve against it. */
  documentUrl?: string,
): OpenApiBlueprint {
  const baseUrl = resolveBaseUrl(doc.servers?.[0]?.url, fallbackBaseUrl, documentUrl);
  const tools: ToolDefinition[] = [];
  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, op] of Object.entries(item)) {
      if (!HTTP_METHODS.has(method.toLowerCase())) continue;
      tools.push(operationToTool(doc, path, method.toUpperCase(), op as OpenApiOperation, item.parameters ?? []));
    }
  }
  return {
    serverName: doc.info?.title ?? "openapi-server",
    serverVersion: doc.info?.version ?? "0.0.0",
    baseUrl,
    tools,
  };
}

function resolveBaseUrl(serverUrl?: string, fallbackBaseUrl?: string, documentUrl?: string): string {
  if (!serverUrl) {
    if (fallbackBaseUrl) return fallbackBaseUrl;
    throw new MavioError("openapi has no servers[] and no fallback baseUrl", "IMPORT_NO_BASE_URL");
  }
  // Absolute, or templated like "{scheme}://host": use as written.
  if (/^[^/]+:\/\//.test(serverUrl)) return serverUrl;
  const origin = fallbackBaseUrl || documentUrl;
  if (!origin) {
    throw new MavioError(`openapi server url "${serverUrl}" is relative; pass a baseUrl`, "IMPORT_NO_BASE_URL");
  }
  return new URL(serverUrl, origin).toString();
}

/** Follows local references ("#/a/b"). External files are not supported. */
function deref<T extends object>(doc: OpenApiDoc, value: T | Reference): T {
  let current: unknown = value;
  for (let hops = 0; hops < 16; hops++) {
    const ref = (current as Partial<Reference> | undefined)?.$ref;
    if (current && typeof ref !== "string") return current as T;
    if (!ref?.startsWith("#/")) break;
    current = ref
      .slice(2)
      .split("/")
      .map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"))
      .reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], doc);
  }
  throw new MavioError(`openapi reference not found: ${(value as Reference).$ref}`, "IMPORT_BAD_REF");
}

const SCHEMA_REF = "#/components/schemas/";

/**
 * Tool schemas travel without the document, so point schema references at
 * "#/$defs/" and collect the schemas they need. Recursive schemas stay finite.
 */
function localizeRefs(doc: OpenApiDoc, node: unknown, defs: Record<string, unknown>): unknown {
  if (Array.isArray(node)) return node.map((n) => localizeRefs(doc, n, defs));
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string" && value.startsWith(SCHEMA_REF)) {
      const name = value.slice(SCHEMA_REF.length);
      if (!(name in defs)) {
        defs[name] = {}; // reserve first, so a cycle stops here
        defs[name] = localizeRefs(doc, deref(doc, { $ref: value }), defs);
      }
      out.$ref = `#/$defs/${name}`;
    } else {
      out[key] = localizeRefs(doc, value, defs);
    }
  }
  return out;
}

function operationToTool(
  doc: OpenApiDoc,
  path: string,
  method: string,
  op: OpenApiOperation,
  shared: Array<OpenApiParameter | Reference>,
): ToolDefinition {
  const name = op.operationId ?? `${method.toLowerCase()}${sanitizePath(path)}`;
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const defs: Record<string, unknown> = {};
  // Operation parameters override path-level ones with the same name and location.
  const params = new Map<string, OpenApiParameter>();
  for (const raw of [...shared, ...(op.parameters ?? [])]) {
    const p = deref<OpenApiParameter>(doc, raw);
    params.set(`${p.in}:${p.name}`, p);
  }
  for (const p of params.values()) {
    const schema = localizeRefs(doc, p.schema ?? { type: "string" }, defs) as Record<string, unknown>;
    properties[p.name] = { ...schema, description: p.description };
    if (p.required) required.push(p.name);
  }
  const body = op.requestBody ? deref<OpenApiRequestBody>(doc, op.requestBody) : undefined;
  const bodySchema = body?.content?.["application/json"]?.schema;
  if (bodySchema) {
    properties["body"] = localizeRefs(doc, bodySchema, defs);
    required.push("body");
  }
  const outputSchema = successSchema(doc, op);
  return {
    name,
    ...(outputSchema ? { outputSchema } : {}),
    description: op.summary ?? op.description ?? `${method} ${path}`,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
      ...(Object.keys(defs).length > 0 ? { $defs: defs } : {}),
      "x-mavio-http": { method, path },
    },
  };
}

/** Schema of the first declared 2xx JSON response, tagged with the status it applies to. */
function successSchema(doc: OpenApiDoc, op: OpenApiOperation): Record<string, unknown> | undefined {
  const statuses = Object.keys(op.responses ?? {})
    .filter((s) => /^2(\d\d|XX)$/i.test(s))
    .sort();
  for (const status of statuses) {
    const content = resolveOrSkip(() => deref<OpenApiRequestBody>(doc, op.responses![status]!))?.content ?? {};
    const json = Object.keys(content).find((t) => /^application\/([\w.-]+\+)?json\b/i.test(t));
    const schema = json ? content[json]?.schema : undefined;
    if (!schema || typeof schema !== "object") continue;
    const defs: Record<string, unknown> = {};
    const local = resolveOrSkip(() => localizeRefs(doc, schema, defs) as Record<string, unknown>);
    if (!local) continue;
    return { ...local, ...(Object.keys(defs).length > 0 ? { $defs: defs } : {}), "x-mavio-status": status.toUpperCase() };
  }
  return undefined;
}

/** Responses only feed drift detection, so a broken reference there must not fail the import. */
function resolveOrSkip<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MavioError && err.code === "IMPORT_BAD_REF") return undefined;
    throw err;
  }
}

function sanitizePath(path: string): string {
  return path
    .split(/[/{}]/)
    .filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");
}
