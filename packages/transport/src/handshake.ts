import type { MCPFrame } from "@mavio/core";

export const UPSTREAM_PROTOCOL_VERSION = "2024-11-05";

export function initializeFrame(): MCPFrame {
  return {
    jsonrpc: "2.0",
    id: "mavio-init",
    method: "initialize",
    params: {
      protocolVersion: UPSTREAM_PROTOCOL_VERSION,
      clientInfo: { name: "mavio-mcp", version: "1" },
      capabilities: {},
    },
  };
}

export const INITIALIZED_FRAME: MCPFrame = { jsonrpc: "2.0", method: "notifications/initialized" };
