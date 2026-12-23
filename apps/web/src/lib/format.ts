import type { ServerRow } from "./api";

const SOURCE_LABEL: Record<string, string> = {
  openapi: "OpenAPI",
  sql: "PostgreSQL",
  graphql: "GraphQL",
  mcp: "MCP server",
  builtin: "Built in",
};

export function sourceLabel(sourceType: string): string {
  return SOURCE_LABEL[sourceType] ?? sourceType;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "never";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "unknown";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString();
}

export function latencyTone(ms: number): "success" | "warning" | "danger" {
  return ms < 200 ? "success" : ms < 1000 ? "warning" : "danger";
}

export const FAIL_STAGE_LABEL: Record<string, string> = {
  transform_request: "Request transform",
  backend: "Backend",
  transform_response: "Response transform",
  schema_validate: "Schema drift",
};

/** Best guess at a starting argument object from a JSON Schema; fills required fields only. */
export function exampleFromSchema(
  schema: Record<string, unknown>,
  defs = (schema.$defs ?? {}) as Record<string, Record<string, unknown>>,
  /** References being expanded, so a recursive schema stops. */
  open: readonly string[] = [],
): unknown {
  if (typeof schema.$ref === "string") {
    const name = schema.$ref.replace(/^#\/\$defs\//, "");
    const target = defs[name];
    return target && !open.includes(name) ? exampleFromSchema(target, defs, [...open, name]) : {};
  }
  const s = schema as {
    type?: string | string[];
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
    items?: Record<string, unknown>;
    enum?: unknown[];
    default?: unknown;
    example?: unknown;
  };
  if (s.default !== undefined) return s.default;
  if (s.example !== undefined) return s.example;
  if (s.enum && s.enum.length) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== "null") : s.type;
  if (type === "object" || s.properties) {
    const out: Record<string, unknown> = {};
    const req = new Set(s.required ?? []);
    for (const [k, v] of Object.entries(s.properties ?? {})) {
      if (req.has(k)) out[k] = exampleFromSchema(v, defs, open);
    }
    return out;
  }
  if (type === "array") return s.items ? [exampleFromSchema(s.items, defs, open)] : [];
  if (type === "integer" || type === "number") return 0;
  if (type === "boolean") return false;
  if (type === "string") return "";
  return null;
}

/** Full class names so Tailwind keeps them. */
export const TONE_TEXT = { success: "text-success", warning: "text-warning", danger: "text-danger" } as const;

/** Where the server lives, in one line: URL, command or DSN host. */
export function transportTarget(s: ServerRow): string {
  const t = s.transport;
  if (t.baseUrl) return t.baseUrl;
  if (t.endpoint) return t.endpoint;
  if (t.command) return t.command;
  if (t.dsn) {
    try {
      const u = new URL(t.dsn);
      return `${u.protocol}//${u.host}${u.pathname}`;
    } catch {
      return "dsn";
    }
  }
  return "";
}
