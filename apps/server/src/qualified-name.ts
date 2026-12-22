import type { ServerDescriptor } from "@mavio/core";

export interface ParsedToolName {
  serverId: string;
  /** Undefined selects the server's default account. */
  accountId?: string;
  toolName: string;
}

/**
 * Parse `serverId.toolName` or `serverId@accountId.toolName`.
 * Splits on the first dot, so tool names may contain dots. Account ids are
 * dot- and @-free by construction (see server_accounts check constraint).
 * Returns null when the name is not namespaced or the selector is empty.
 */
export function parseToolName(fqName: string): ParsedToolName | null {
  const dot = fqName.indexOf(".");
  if (dot < 0) return null;
  const head = fqName.slice(0, dot);
  const toolName = fqName.slice(dot + 1);
  if (!toolName) return null;
  const at = head.indexOf("@");
  if (at < 0) return head ? { serverId: head, toolName } : null;
  const serverId = head.slice(0, at);
  const accountId = head.slice(at + 1);
  if (!serverId || !accountId) return null;
  return { serverId, accountId, toolName };
}

/** Per-account transport overrides (URL, env, headers) merged over the server transport. */
export function withAccountOverrides(
  descriptor: ServerDescriptor,
  overrides: Record<string, unknown>,
): ServerDescriptor {
  if (Object.keys(overrides).length === 0) return descriptor;
  return {
    ...descriptor,
    transport: { ...descriptor.transport, ...overrides } as ServerDescriptor["transport"],
  };
}
