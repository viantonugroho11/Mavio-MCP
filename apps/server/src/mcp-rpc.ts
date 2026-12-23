import type { MCPFrame, Principal } from "@mavio/core";

/** An error the client gets as a JSON-RPC error. */
export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: Record<string, unknown>) {
    super(message);
  }
}

/** Notifications and replies to our own messages: JSON-RPC allows no answer to them. */
export function needsNoReply(frame: MCPFrame): boolean {
  return !frame.method || (frame.id === undefined && frame.method.startsWith("notifications/"));
}

/** Session ids are not secret from every caller, so the principal is part of the scope. */
export function processScope(sessionId: string | undefined, principal: Principal | undefined): string | undefined {
  return sessionId ? JSON.stringify([sessionId, principal?.id ?? null]) : undefined;
}
