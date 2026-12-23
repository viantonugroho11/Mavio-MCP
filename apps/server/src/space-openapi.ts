import type { VisibleTool } from "./router.service.js";

/**
 * ADR-030 item 6: OpenAPI 3.1 for the tools one Space token may call. Each tool
 * gets its own path, so a generator produces one typed function per tool.
 */
export function buildSpaceOpenApi(tools: VisibleTool[]): Record<string, unknown> {
  const schemas: Record<string, unknown> = {
    ToolResult: {
      type: "object",
      required: ["content", "isError"],
      properties: {
        content: {
          type: "array",
          description: "The tool's answer. Text blocks usually hold JSON.",
          items: { type: "object", required: ["type"], properties: { type: { type: "string" }, text: { type: "string" } } },
        },
        isError: { type: "boolean", description: "The tool ran and reported a failure." },
      },
    },
    Error: {
      type: "object",
      required: ["error", "message"],
      properties: { error: { type: "string" }, message: { type: "string" }, details: {} },
    },
  };
  const paths: Record<string, unknown> = {};
  const usedIds = new Set<string>();

  for (const tool of tools) {
    const id = uniqueId(tool.name, usedIds);
    const body = hoistDefs(tool.inputSchema, id, schemas);
    const required = Array.isArray(body.required) && body.required.length > 0;
    paths[`/tools/${encodeURIComponent(tool.name)}:invoke`] = {
      post: {
        operationId: id,
        summary: tool.description ?? tool.name,
        tags: [tool.server],
        "x-mavio-effect": tool.effect,
        parameters: [
          {
            name: "Idempotency-Key",
            in: "header",
            required: false,
            description: "Repeating a call with the same key within 24 hours returns the first result.",
            schema: { type: "string", pattern: "^[A-Za-z0-9_\\-:.]{1,128}$" },
          },
        ],
        requestBody: { required, content: { "application/json": { schema: body } } },
        responses: {
          "200": {
            description: "The tool ran. Check `isError`.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ToolResult" } } },
          },
          default: {
            description: "The call was refused or the upstream failed.",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    };
  }

  return {
    openapi: "3.1.0",
    info: { title: "Mavio Space tools", version: "1" },
    // Relative to this document, so it is right behind any proxy or host name.
    servers: [{ url: "/space/v1" }],
    security: [{ spaceToken: [] }],
    paths,
    components: {
      securitySchemes: { spaceToken: { type: "http", scheme: "bearer", description: "Space access token (mst_...)" } },
      schemas,
    },
  };
}

function uniqueId(name: string, used: Set<string>): string {
  const base = name.replace(/[^A-Za-z0-9]+/g, "_");
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
  used.add(id);
  return id;
}

/**
 * Tool schemas refer to their own "#/$defs/". Inside a larger document that
 * pointer would start at the document root, so move them to components.
 */
function hoistDefs(schema: Record<string, unknown>, id: string, schemas: Record<string, unknown>): Record<string, unknown> {
  const { $defs, ...rest } = schema;
  const component = (name: string): string => `${id}.${name.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
  const rewrite = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (typeof node !== "object" || node === null) return node;
    return Object.fromEntries(
      Object.entries(node).map(([k, v]) =>
        k === "$ref" && typeof v === "string" && v.startsWith("#/$defs/")
          ? [k, `#/components/schemas/${component(v.slice("#/$defs/".length))}`]
          : [k, rewrite(v)],
      ),
    );
  };
  for (const [name, def] of Object.entries(($defs ?? {}) as Record<string, unknown>)) {
    schemas[component(name)] = rewrite(def);
  }
  return rewrite(rest) as Record<string, unknown>;
}
