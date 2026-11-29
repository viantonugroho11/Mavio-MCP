import { createHash } from "node:crypto";
import type { Redis } from "@mavio/cache";
import type { MCPFrame } from "@mavio/core";
import { SESSION_LIMIT_ERROR_CODE } from "./mcp-session.store.js";

/**
 * ADR-030 item 4: plain HTTP/JSON gateway for Space apps over the Router
 * dispatch path. This module holds the pure parts — router frame to HTTP
 * mapping and idempotency — so the controller stays thin.
 */

export interface HttpResult {
  status: number;
  body: Record<string, unknown>;
}

const ROUTER_CODE_TO_HTTP: Record<number, { status: number; error: string }> = {
  [-32602]: { status: 422, error: "invalid_arguments" },
  [-32001]: { status: 404, error: "not_found" },
  [-32002]: { status: 409, error: "server_not_approved" },
  [-32003]: { status: 403, error: "forbidden" },
  [-32011]: { status: 429, error: "rate_limited" },
  [SESSION_LIMIT_ERROR_CODE]: { status: 429, error: "session_limit" },
  [-32020]: { status: 409, error: "upstream_consent_required" },
  [-32010]: { status: 503, error: "upstream_unavailable" },
  [-32000]: { status: 502, error: "upstream_failed" },
};

/** Maps a router response frame to an HTTP status + JSON body. */
export function frameToHttp(frame: MCPFrame): HttpResult {
  const err = (frame as { error?: { code: number; message: string; data?: unknown } }).error;
  if (err) {
    const mapped = ROUTER_CODE_TO_HTTP[err.code] ?? { status: 500, error: "internal_error" };
    const body: Record<string, unknown> = { error: mapped.error, message: err.message };
    if (err.data !== undefined) body.details = err.data;
    return { status: mapped.status, body };
  }
  const result = (frame.result ?? {}) as { content?: unknown; isError?: boolean };
  // A tool that ran and reported failure is still a successful HTTP exchange.
  return { status: 200, body: { content: result.content ?? [], isError: result.isError === true } };
}

export function isJsonObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_\-:.]{1,128}$/;

export function validIdempotencyKey(key: string | undefined): key is string {
  return typeof key === "string" && IDEMPOTENCY_KEY_RE.test(key);
}

/** Stable fingerprint of a call so a key cannot be replayed for different input. */
export function requestFingerprint(tool: string, args: Record<string, unknown>): string {
  return createHash("sha256").update(tool).update("\0").update(stableStringify(args)).digest("hex");
}

function stableStringify(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  if (isJsonObject(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

type Stored = { state: "pending"; fp: string } | { state: "done"; fp: string; result: HttpResult };

export type IdempotencyBegin =
  | { kind: "new" }
  | { kind: "replay"; result: HttpResult }
  | { kind: "in_progress" }
  | { kind: "mismatch" };

export interface IdempotencyStore {
  begin(scope: string, key: string, fingerprint: string): Promise<IdempotencyBegin>;
  complete(scope: string, key: string, fingerprint: string, result: HttpResult): Promise<void>;
  abandon(scope: string, key: string): Promise<void>;
}

const IDEMPOTENCY_TTL_SECONDS = 24 * 3600;
const PENDING_TTL_SECONDS = 300;

function decide(raw: string | null, fp: string): IdempotencyBegin {
  if (!raw) return { kind: "in_progress" };
  const stored = JSON.parse(raw) as Stored;
  if (stored.fp !== fp) return { kind: "mismatch" };
  if (stored.state === "pending") return { kind: "in_progress" };
  return { kind: "replay", result: stored.result };
}

/** Shared across replicas. The pending marker is claimed with SET NX. */
export class RedisIdempotencyStore implements IdempotencyStore {
  constructor(private readonly redis: Redis) {}

  private k(scope: string, key: string): string {
    return `mavio:space:idem:${scope}:${key}`;
  }

  async begin(scope: string, key: string, fp: string): Promise<IdempotencyBegin> {
    const pending: Stored = { state: "pending", fp };
    const ok = await this.redis.set(this.k(scope, key), JSON.stringify(pending), "EX", PENDING_TTL_SECONDS, "NX");
    if (ok === "OK") return { kind: "new" };
    return decide(await this.redis.get(this.k(scope, key)), fp);
  }

  async complete(scope: string, key: string, fp: string, result: HttpResult): Promise<void> {
    const done: Stored = { state: "done", fp, result };
    await this.redis.set(this.k(scope, key), JSON.stringify(done), "EX", IDEMPOTENCY_TTL_SECONDS);
  }

  async abandon(scope: string, key: string): Promise<void> {
    await this.redis.del(this.k(scope, key));
  }
}

/** Single-process store for tests and Redis-less dev. */
export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly map = new Map<string, string>();

  async begin(scope: string, key: string, fp: string): Promise<IdempotencyBegin> {
    const k = `${scope}:${key}`;
    if (!this.map.has(k)) {
      this.map.set(k, JSON.stringify({ state: "pending", fp } satisfies Stored));
      return { kind: "new" };
    }
    return decide(this.map.get(k) ?? null, fp);
  }

  async complete(scope: string, key: string, fp: string, result: HttpResult): Promise<void> {
    this.map.set(`${scope}:${key}`, JSON.stringify({ state: "done", fp, result } satisfies Stored));
  }

  async abandon(scope: string, key: string): Promise<void> {
    this.map.delete(`${scope}:${key}`);
  }
}

/** Only results worth replaying are kept; 5xx/429 let the client retry. */
export function shouldStore(result: HttpResult): boolean {
  return result.status < 500 && result.status !== 429;
}
