/**
 * The data inside a tool result. The router returns every result as one JSON
 * text block, and a mirrored MCP server nests its own result inside that one.
 */
const MCP_RESULT_KEYS = new Set(["content", "structuredContent", "isError", "_meta"]);

export function toolPayload(result: unknown): unknown {
  let current = result;
  // Router envelope, then the upstream MCP envelope.
  for (let i = 0; i < 2; i++) {
    const inner = unwrap(current);
    if (inner === undefined) return current;
    current = inner;
  }
  return current;
}

function unwrap(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const r = value as { content?: unknown; structuredContent?: unknown };
  if (!Array.isArray(r.content) || !Object.keys(value).every((k) => MCP_RESULT_KEYS.has(k))) return undefined;
  if (r.structuredContent !== undefined) return r.structuredContent;
  if (r.content.length !== 1) return undefined;
  const block = r.content[0] as { type?: unknown; text?: unknown } | null;
  if (block?.type !== "text" || typeof block.text !== "string") return undefined;
  try {
    return JSON.parse(block.text);
  } catch {
    return block.text;
  }
}
