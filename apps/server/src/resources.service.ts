import { Inject, Injectable } from "@nestjs/common";
import { NotFoundError, type MCPFrame, type Principal, type ServerDescriptor } from "@mavio/core";
import { RateLimiter, type Redis } from "@mavio/cache";
import { Actions, spaceContextOf, type PolicyEngine } from "@mavio/rbac";
import { defaultAccountId, type Registry, type ServerAccount } from "@mavio/registry";
import type { AcquireOptions, Session, TransportManager } from "@mavio/transport";
import { AuditService } from "./audit.module.js";
import { REDIS } from "./cache.module.js";
import { McpSessionStore } from "./mcp-session.store.js";
import { processScope, RpcError } from "./mcp-rpc.js";
import { withAccountOverrides } from "./qualified-name.js";
import { POLICY_ENGINE } from "./rbac.module.js";
import { REGISTRY, TRANSPORT_MANAGER } from "./registry.module.js";
import {
  applyInjection,
  UPSTREAM_TOKEN_SERVICE,
  type UpstreamTokenService,
  userCredentialSpec,
} from "./upstream-auth.module.js";
import { withTimeout } from "./with-timeout.js";

export const REQUEST_TIMEOUT_MS = 30_000;
const LIST_TIMEOUT_MS = 10_000;
const MAX_PAGES = 20;
const MCP_TRANSPORTS = new Set(["stdio", "sse", "ws", "streamable-http"]);

/** `metadata.resources` of a server. Off unless an administrator turns it on. */
export interface ResourceSettings {
  enabled: boolean;
  /** How often to look for changes when the server cannot announce them. */
  pollSeconds?: number;
}

export interface ResourceAddress {
  serverId: string;
  accountId?: string;
  /** The URI as the upstream server knows it. */
  uri: string;
}

export interface ResourceTarget {
  /** With the account's settings and the caller's credential applied. */
  descriptor: ServerDescriptor;
  accountId: string;
  /** The upstream server sees who is asking, so its answer may differ per principal. */
  perPrincipal: boolean;
}

export function formatResourceUri({ serverId, accountId, uri }: ResourceAddress): string {
  return `mavio://${serverId}${accountId ? `@${accountId}` : ""}/${encodeURIComponent(uri)}`;
}

export function parseResourceUri(value: unknown): ResourceAddress {
  const m = typeof value === "string" ? /^mavio:\/\/([^/@]+)(?:@([^/@]+))?\/([^/]+)$/.exec(value) : null;
  try {
    if (m) return { serverId: m[1]!, ...(m[2] ? { accountId: m[2] } : {}), uri: decodeURIComponent(m[3]!) };
  } catch {
    // malformed escape
  }
  throw new RpcError(-32602, "uri must be one that resources/list returned");
}

export function resourceSettings(descriptor: ServerDescriptor): ResourceSettings | null {
  const settings = (descriptor.metadata as { resources?: ResourceSettings } | undefined)?.resources;
  return settings?.enabled && MCP_TRANSPORTS.has(descriptor.transport.type) ? settings : null;
}

/** Resources of upstream MCP servers, under `mavio://{server}/{uri}` (ADR-028). */
@Injectable()
export class ResourcesService {
  private readonly limiter: RateLimiter;

  constructor(
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(TRANSPORT_MANAGER) private readonly transports: TransportManager,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
    @Inject(UPSTREAM_TOKEN_SERVICE) private readonly upstream: UpstreamTokenService,
    @Inject(REDIS) redis: Redis,
    private readonly audit: AuditService,
    private readonly sessions: McpSessionStore,
  ) {
    this.limiter = new RateLimiter(redis);
  }

  async list(servers: ServerDescriptor[], principal?: Principal, sessionId?: string): Promise<Array<Record<string, unknown>>> {
    const perServer = await Promise.all(
      servers.map(async (s) => {
        if (!resourceSettings(s) || !(await this.mayRead(principal, s))) return [];
        try {
          const target = await this.target(principal, { serverId: s.id });
          return await withTimeout(this.listOne(target, processScope(sessionId, principal)), LIST_TIMEOUT_MS);
        } catch (err) {
          // One server that is down or not connected yet must not hide the others.
          console.warn(`[resources] ${s.id}: ${(err as Error).message}`);
          return [];
        }
      }),
    );
    return perServer.flat();
  }

  async read(address: ResourceAddress, principal?: Principal, sessionId?: string): Promise<unknown> {
    let outcome: "ok" | "error" | "denied" = "error";
    try {
      const target = await this.target(principal, address);
      await this.checkLimits(target, address, principal, sessionId);
      const result = await this.withSession(target, { scope: processScope(sessionId, principal) }, (s) => this.fetch(s, address.uri));
      outcome = "ok";
      return {
        ...result,
        contents: result.contents.map((c) => ({
          ...c,
          uri: formatResourceUri({ ...address, uri: typeof c.uri === "string" ? c.uri : address.uri }),
        })),
      };
    } catch (err) {
      if (err instanceof RpcError && err.code === -32003) outcome = "denied";
      throw err;
    } finally {
      this.audit.log({
        actorId: principal?.id ?? null,
        actorType: principal?.type ?? null,
        action: "resource.read",
        resource: { server: address.serverId, uri: address.uri },
        outcome,
        metadata: { sessionId: sessionId ?? null },
      });
    }
  }

  /** The resource as the upstream server returns it. */
  async fetch(session: Session, uri: string): Promise<{ contents: Array<Record<string, unknown>> }> {
    const result = await this.request(session, "resources/read", { uri });
    return { ...result, contents: Array.isArray(result.contents) ? (result.contents as Array<Record<string, unknown>>) : [] };
  }

  async request(session: Session, method: string, params: Record<string, unknown>): Promise<Record<string, unknown>> {
    const reply = await withTimeout(session.send({ jsonrpc: "2.0", id: `${method}-${++requestCounter}`, method, params }), REQUEST_TIMEOUT_MS);
    if (reply.error) throw new RpcError(reply.error.code, reply.error.message);
    return (reply.result ?? {}) as Record<string, unknown>;
  }

  async withSession<T>(target: ResourceTarget, opts: Omit<AcquireOptions, "owner">, run: (s: Session) => Promise<T>): Promise<T> {
    const session = await this.transports.acquire(target.descriptor.transport, { ...opts, owner: target.descriptor.id });
    try {
      return await run(session);
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  open(target: ResourceTarget, opts: Omit<AcquireOptions, "owner">): Promise<Session> {
    return this.transports.acquire(target.descriptor.transport, { ...opts, owner: target.descriptor.id });
  }

  async mayRead(principal: Principal | undefined, descriptor: ServerDescriptor): Promise<boolean> {
    // A Space grant names tools; it says nothing about resources.
    if (!principal || spaceContextOf(principal.attributes)) return false;
    if (principal.scopes.includes("*")) return true;
    const decision = await this.policy.can(principal, Actions.ResourceRead, {
      workspace: descriptor.workspaceId,
      project: descriptor.projectId,
      server: descriptor.id,
    });
    return decision.allowed;
  }

  /** Whether the principal may still read resources of a server; false when it is gone. */
  async allowed(principal: Principal, serverId: string): Promise<boolean> {
    try {
      return await this.mayRead(principal, await this.registry.get(serverId));
    } catch (err) {
      if (err instanceof NotFoundError) return false;
      throw err;
    }
  }

  /** Where to read a resource, or an RpcError saying why this principal cannot. */
  async target(principal: Principal | undefined, { serverId, accountId }: Omit<ResourceAddress, "uri">): Promise<ResourceTarget> {
    const base = await this.find(() => this.registry.get(serverId));
    if (!(await this.mayRead(principal, base))) throw new RpcError(-32003, `authz denied: reading resources of ${serverId}`);
    if (base.approvalStatus && base.approvalStatus !== "approved") throw new RpcError(-32002, `server ${serverId} not approved`);
    if (!resourceSettings(base)) throw new RpcError(-32002, `server ${serverId} does not offer resources`);
    const account: ServerAccount = await this.find(() => this.registry.accounts.resolve(serverId, accountId));
    if (!account.enabled) throw new RpcError(-32002, `account ${account.label} on ${serverId} is disabled`);

    const descriptor = withAccountOverrides(base, account.transportOverrides);
    const auth = await this.upstream.resolveForDispatch(principal, descriptor, account.id);
    if (auth.kind === "credential_required") {
      throw new RpcError(-32021, `Connect to ${auth.label} first`, { serverId: auth.serverId, label: auth.label });
    }
    if (auth.kind === "consent_required") {
      throw new RpcError(-32020, `upstream consent required: ${auth.providerId}`, { providerId: auth.providerId, consentUrl: auth.consentUrl });
    }
    return {
      descriptor: auth.kind === "ready" ? applyInjection(descriptor, auth.injection) : descriptor,
      accountId: account.id,
      perPrincipal: auth.kind === "ready" || Boolean(userCredentialSpec(descriptor)),
    };
  }

  private async find<T>(get: () => Promise<T>): Promise<T> {
    try {
      return await get();
    } catch (err) {
      if (err instanceof NotFoundError) throw new RpcError(-32001, err.message);
      throw err;
    }
  }

  private async listOne(target: ResourceTarget, scope: string | undefined): Promise<Array<Record<string, unknown>>> {
    const { id } = target.descriptor;
    const accountId = target.accountId === defaultAccountId(id) ? undefined : target.accountId;
    return this.withSession(target, { scope }, async (session) => {
      const out: Array<Record<string, unknown>> = [];
      let cursor: unknown;
      for (let page = 0; page < MAX_PAGES; page++) {
        const result = await this.request(session, "resources/list", cursor ? { cursor } : {});
        for (const r of Array.isArray(result.resources) ? (result.resources as Array<Record<string, unknown>>) : []) {
          if (typeof r.uri === "string") out.push({ ...r, uri: formatResourceUri({ serverId: id, accountId, uri: r.uri }) });
        }
        cursor = result.nextCursor;
        if (!cursor) break;
      }
      return out;
    });
  }

  /** The same limits as for tool calls, on the same counters. */
  private async checkLimits(target: ResourceTarget, address: ResourceAddress, principal?: Principal, sessionId?: string): Promise<void> {
    const rpm = Number((target.descriptor.metadata as { rateLimitRpm?: number } | undefined)?.rateLimitRpm ?? 0);
    if (rpm > 0) {
      const scope = `${target.descriptor.id}@${target.accountId}:${principal?.id ?? "anon"}`;
      const result = await this.limiter.check(scope, rpm, 60);
      if (!result.allowed) throw new RpcError(-32011, `server rate limit exceeded (resetAt=${result.resetAt})`);
    }
    if (sessionId) {
      const check = this.sessions.preCall(sessionId, "resources/read", JSON.stringify(address));
      if (!check.allowed) throw new RpcError(check.code, check.message);
    }
  }
}

let requestCounter = 0;

export function rpcErrorFrame(id: MCPFrame["id"], err: unknown): MCPFrame {
  const error =
    err instanceof RpcError
      ? { code: err.code, message: err.message, ...(err.data ? { data: err.data } : {}) }
      : { code: -32000, message: (err as Error).message };
  return { jsonrpc: "2.0", id: id ?? null, error };
}
