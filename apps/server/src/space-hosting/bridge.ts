/**
 * ADR-034 bridge checks: everything the host does with a message from a hosted
 * page before a tool is touched. Pure, so each rule is tested directly.
 */

export class BridgeRefused extends Error {
  constructor(
    readonly code: BridgeRefusalCode,
    message: string,
  ) {
    super(message);
    this.name = "BridgeRefused";
  }
}

export type BridgeRefusalCode =
  | "BAD_MESSAGE"
  | "TOOL_NOT_DECLARED"
  | "VAULT_REFERENCE"
  | "BAD_ROUTE"
  | "BAD_LINK"
  | "RATE_LIMITED"
  | "ROW_FILTER_UNSUPPORTED";

export interface CallMessage {
  type: "call";
  id: string;
  integration: string;
  tool: string;
  args: Record<string, unknown>;
}

const MAX_ARGS_DEPTH = 20;

/** Rejects `{{vault:...}}` anywhere in the argument tree (ADR-034 / workbench finding). */
export function containsVaultReference(value: unknown, depth = 0): boolean {
  if (depth > MAX_ARGS_DEPTH) return true;
  if (typeof value === "string") return /\{\{\s*vault:/i.test(value);
  if (Array.isArray(value)) return value.some((v) => containsVaultReference(v, depth + 1));
  if (value && typeof value === "object") {
    return Object.values(value).some((v) => containsVaultReference(v, depth + 1));
  }
  return false;
}

/**
 * Validates a `call` message. `declared` is the Space's declared `tools` list as
 * `integration.tool` strings. Throws BridgeRefused with the ADR error code.
 */
export function validateCallMessage(raw: unknown, declared: ReadonlySet<string>): CallMessage {
  if (!raw || typeof raw !== "object") throw new BridgeRefused("BAD_MESSAGE", "message must be an object");
  const m = raw as Record<string, unknown>;
  if (m.type !== "call") throw new BridgeRefused("BAD_MESSAGE", "unknown message type");
  if (typeof m.id !== "string" || m.id.length === 0 || m.id.length > 128) {
    throw new BridgeRefused("BAD_MESSAGE", "id must be a non-empty string");
  }
  if (typeof m.integration !== "string" || typeof m.tool !== "string") {
    throw new BridgeRefused("BAD_MESSAGE", "integration and tool must be strings");
  }
  if (!declared.has(`${m.integration}.${m.tool}`)) {
    throw new BridgeRefused("TOOL_NOT_DECLARED", `tool not declared: ${m.integration}.${m.tool}`);
  }
  if (!m.args || typeof m.args !== "object" || Array.isArray(m.args)) {
    throw new BridgeRefused("BAD_MESSAGE", "args must be an object");
  }
  if (containsVaultReference(m.args)) {
    throw new BridgeRefused("VAULT_REFERENCE", "vault references are refused in Space arguments");
  }
  // Confirmation is a person's click in the portal, never a page field.
  if ("confirmed" in m) {
    throw new BridgeRefused("BAD_MESSAGE", "confirmed is set by the host, not the page");
  }
  return {
    type: "call",
    id: m.id,
    integration: m.integration,
    tool: m.tool,
    args: m.args as Record<string, unknown>,
  };
}

/** In-page route: a relative path inside the Space, never a URL. */
export function validateRoute(path: unknown): string {
  if (typeof path !== "string" || path.length === 0 || path.length > 512) {
    throw new BridgeRefused("BAD_ROUTE", "route must be a non-empty string");
  }
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || /[\u0000-\u001f]/.test(path)) {
    throw new BridgeRefused("BAD_ROUTE", "route must be an absolute path inside the Space");
  }
  return path;
}

/** Outbound link: https only. The portal decides whether to open it. */
export function validateOpenLink(url: unknown): string {
  if (typeof url !== "string" || url.length > 2048) throw new BridgeRefused("BAD_LINK", "link must be a string");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new BridgeRefused("BAD_LINK", "link is not a URL");
  }
  if (parsed.protocol !== "https:") throw new BridgeRefused("BAD_LINK", "only https links can be opened");
  return parsed.toString();
}

/**
 * Sliding-window limit per viewer per Space (ADR-034: 60 calls per minute).
 * The clock is injected so the window can be tested without timers.
 */
export class CallRateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit = 60,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Records one call. Throws RATE_LIMITED when the key is over the limit. */
  take(key: string): void {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (recent.length >= this.limit) {
      this.hits.set(key, recent);
      throw new BridgeRefused("RATE_LIMITED", "too many calls, slow down");
    }
    recent.push(t);
    this.hits.set(key, recent);
  }
}
