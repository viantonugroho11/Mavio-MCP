import type { ImporterBlueprint, ImporterTransport, ToolDefinition } from "@mavio/sdk";
import { PluginError } from "./host.js";

const URL_FIELD: Record<ImporterTransport["type"], string> = {
  http: "baseUrl",
  graphql: "endpoint",
  sse: "url",
  ws: "url",
  "streamable-http": "url",
};

/**
 * Rebuilds what a plugin importer returned from the parts we accept. A `stdio`
 * transport would run a program outside the plugin's process, and `auth` names a
 * server secret to send to a URL the plugin picks, so neither gets through.
 */
export function checkBlueprint(raw: unknown): ImporterBlueprint {
  const bp = record(raw, "blueprint");
  const transport = record(bp.transport, "transport");
  const type = String(transport.type);
  if (!Object.hasOwn(URL_FIELD, type)) throw new PluginError(`plugin importers cannot create a ${type} server`);
  if (transport.auth !== undefined && record(transport.auth, "auth").type !== "none") {
    throw new PluginError("plugin importers cannot use server secrets; let users add their own credentials");
  }
  const field = URL_FIELD[type as ImporterTransport["type"]];
  const url = String(transport[field]);
  const allowed = type === "ws" ? ["ws:", "wss:"] : ["http:", "https:"];
  if (!URL.canParse(url) || !allowed.includes(new URL(url).protocol)) throw new PluginError(`transport.${field} is not a valid URL`);
  const headers = transport.headers === undefined ? undefined : record(transport.headers, "headers");
  if (headers && !Object.values(headers).every((v) => typeof v === "string")) throw new PluginError("headers must be strings");

  const tools = record(bp.capabilities, "capabilities").tools;
  if (!Array.isArray(tools)) throw new PluginError("capabilities.tools must be a list");
  const serverName = text(bp.serverName, "serverName");
  const serverVersion = text(bp.serverVersion, "serverVersion");
  return {
    serverName,
    serverVersion,
    transport: { type, [field]: url, ...(headers ? { headers } : {}) } as unknown as ImporterTransport,
    capabilities: { tools: tools.map(checkTool), serverInfo: { name: serverName, version: serverVersion } },
  };
}

function checkTool(raw: unknown): ToolDefinition {
  const t = record(raw, "tool");
  return {
    name: text(t.name, "tool.name"),
    ...(typeof t.description === "string" ? { description: t.description } : {}),
    inputSchema: record(t.inputSchema ?? { type: "object", properties: {} }, "tool.inputSchema"),
    ...(t.outputSchema !== undefined ? { outputSchema: record(t.outputSchema, "tool.outputSchema") } : {}),
    ...(t.annotations !== undefined ? { annotations: record(t.annotations, "tool.annotations") } : {}),
  };
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new PluginError(`${what} must be an object`);
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || !value) throw new PluginError(`${what} must be a non-empty string`);
  return value;
}
