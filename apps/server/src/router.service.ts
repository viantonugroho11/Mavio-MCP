import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import type { MCPFrame, Principal, ServerCapabilities, ServerDescriptor, ToolDefinition, TransportDescriptor } from "@mavio/core";
import { McpSessionStore } from "./mcp-session.store.js";
import { bearerHeaderFromAuth, CircuitBreaker, CircuitOpenError, NotFoundError } from "@mavio/core";
import { Actions, spaceContextOf, spaceEffectAllows, spaceScopeAllows, type PolicyEngine } from "@mavio/rbac";
import { REDACTED, Registry, TraceRepository } from "@mavio/registry";
import type { FailStage, HopRecord, ServerAccount } from "@mavio/registry";
import { parseToolName, withAccountOverrides } from "./qualified-name.js";

const PROBE_TIMEOUT_MS = 10_000;

export interface AccountProbeResult {
  ok: boolean;
  accountId: string;
  code?: "disabled" | "credential_required" | "consent_required" | "upstream_error" | "timeout" | "transport_error";
  latencyMs?: number;
  toolCount?: number;
  error?: string;
}

import { TransportManager, type Session } from "@mavio/transport";
import {
  CapabilityCache,
  InvalidationBus,
  NotificationBus,
  RateLimiter,
  type Redis,
} from "@mavio/cache";
import type { MavioConfig, ToolSurfaceMode } from "@mavio/config";
import {
  BREAKER_STATE_VALUE,
  injectTraceHeaders,
  MavioMetrics,
  SpanKind,
  withSpan,
} from "@mavio/observability";
import { request } from "undici";
import { callBuiltinTool, type BuiltinToolsConfig } from "@mavio/builtin";
import { REGISTRY, TRANSPORT_MANAGER } from "./registry.module.js";
import { TRACE_REPO } from "./trace.module.js";
import { TraceFailureReporter } from "./trace-failure-reporter.js";
import {
  CAPABILITY_CACHE,
  INVALIDATION_BUS,
  NOTIFICATION_BUS,
  REDIS,
} from "./cache.module.js";
import { POLICY_ENGINE } from "./rbac.module.js";
import { MAVIO_CONFIG } from "./config.module.js";
import { DEFAULT_MAX_RESULT_CHARS, capResultText } from "./result-cap.js";
import { annotationsForEffect, resolveToolEffect, type ToolEffect } from "./tool-effect.js";
import { ToolSearchIndex, type SearchHit, type SearchOptions, type SearchableTool } from "./meta-tools/search.js";
import { DISCOVERY_TOOLS, MetaToolArgumentError, isDiscoveryTool, publicSchema, runDiscoveryTool, type DiscoveryDeps } from "./meta-tools/discovery.js";
import { EXECUTE_TOOL, parseExecuteArgs, runExecutions, type MetaRun } from "./meta-tools/execute.js";
import { RequestBuildError, isBadArguments, isRequestBuildFailure } from "./fail-stage.js";
import { diffAgainstSchema, type SchemaDiff } from "./schema-drift.js";
import { METRICS } from "./observability.module.js";
import { SqlDispatcher } from "./sql-dispatcher.js";
import { NosqlDispatcher } from "./nosql-dispatcher.js";
import type { NosqlMeta } from "@mavio/import-nosql";
import { GraphqlDispatcher } from "./graphql-dispatcher.js";
import { AuditService } from "./audit.module.js";
import { PluginError, type PluginManager } from "@mavio/plugin";
import { PLUGIN_MANAGER } from "./plugin.module.js";
import { processScope, RpcError } from "./mcp-rpc.js";
import { withTimeout } from "./with-timeout.js";
import { parseResourceUri, resourceSettings, ResourcesService, rpcErrorFrame } from "./resources.service.js";
import { ResourceSubscriptions } from "./resource-subscriptions.js";
import {
  applyInjection,
  UPSTREAM_TOKEN_SERVICE,
  UpstreamTokenService,
} from "./upstream-auth.module.js";

interface DispatchResult {
  result: unknown;
  isError: boolean;
  backendRequest?: Record<string, unknown>;
  backendResponse?: Record<string, unknown>;
  /** The backend answered, but its answer could not be read as declared. */
  unreadable?: boolean;
  /** The part of the response the tool's output schema describes; absent when it does not apply. */
  comparable?: { value: unknown; status?: number };
}

/** Filled in while dispatching, so a trace still has the request when the backend throws. */
interface DispatchCapture {
  backendRequest?: Record<string, unknown>;
}

interface CallOptions {
  /** Return the whole result; the caller applies `router.maxResultChars` itself. */
  uncapped?: boolean;
  metaRun?: MetaRun;
}

const SEARCH_INDEX_TTL_MS = 5 * 60 * 1000;
const META_TOOL_PREFIX = "mavio_";
const META_SURFACE_INSTRUCTIONS =
  "This server lists four tools instead of every upstream tool. Find a tool with mavio_search_tools, " +
  "read its arguments with mavio_get_tool_schema, then run it with mavio_execute_tools.";

@Injectable()
export class RouterService implements OnModuleInit {
  private readonly breaker: CircuitBreaker;
  private readonly limiter: RateLimiter;
  private readonly maxResultChars: number;
  private readonly builtinTools: BuiltinToolsConfig;
  private readonly routerConfig: MavioConfig["router"];
  /** Breaker keys seen per server; there is one per account. */
  private readonly breakerKeys = new Map<string, Set<string>>();
  private searchIndex: { builtAt: number; index: Promise<ToolSearchIndex> } | null = null;

  private readonly traceFailures: TraceFailureReporter;

  constructor(
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(TRANSPORT_MANAGER) private readonly transports: TransportManager,
    @Inject(CAPABILITY_CACHE) private readonly cache: CapabilityCache,
    @Inject(INVALIDATION_BUS) private readonly bus: InvalidationBus,
    @Inject(NOTIFICATION_BUS) private readonly notify: NotificationBus,
    @Inject(POLICY_ENGINE) private readonly policy: PolicyEngine,
    @Inject(MAVIO_CONFIG) config: MavioConfig,
    @Inject(REDIS) redis: Redis,
    @Inject(METRICS) private readonly metrics: MavioMetrics,
    private readonly sql: SqlDispatcher,
    private readonly nosql: NosqlDispatcher,
    private readonly graphql: GraphqlDispatcher,
    private readonly audit: AuditService,
    @Inject(UPSTREAM_TOKEN_SERVICE) private readonly upstream: UpstreamTokenService,
    @Inject(TRACE_REPO) private readonly traces: TraceRepository,
    private readonly mcpSessions: McpSessionStore,
    @Inject(PLUGIN_MANAGER) private readonly plugins: PluginManager,
    private readonly resources: ResourcesService,
    private readonly subscriptions: ResourceSubscriptions,
  ) {
    this.traceFailures = new TraceFailureReporter(metrics);
    this.breaker = new CircuitBreaker(config.router.circuitBreaker ?? {});
    this.routerConfig = config.router;
    this.limiter = new RateLimiter(redis);
    this.maxResultChars = config.router.maxResultChars ?? DEFAULT_MAX_RESULT_CHARS;
    this.builtinTools = config.builtin.enabled ? config.builtin.tools : {};
  }

  onModuleInit(): void {
    this.bus.onEvent((event) => {
      if (event.kind === "servers" || event.kind === "server") this.searchIndex = null;
      if (event.kind === "servers") {
        void this.cache.invalidate();
        this.transports.retire();
      } else if (event.kind === "server" && event.serverId) {
        void this.cache.invalidate(event.serverId);
        this.sql.invalidate(event.serverId);
        this.transports.retire(event.serverId);
      }
    });
  }

  async invalidate(serverId?: string): Promise<void> {
    await this.cache.invalidate(serverId);
    if (serverId) this.sql.invalidate(serverId);
    this.transports.retire(serverId);
    this.searchIndex = null;
    const evt = serverId ? { kind: "server" as const, serverId } : { kind: "servers" as const };
    await this.bus.publish(evt);
    // Egress fanout (ADR-022 M3): every capability change turns into a
    // durable notification so late/reconnecting subscribers replay via
    // Last-Event-ID rather than missing the frame.
    await this.notify.publish({
      method: "notifications/tools/list_changed",
      params: evt,
    });
  }

  private async loadServers(): Promise<ServerDescriptor[]> {
    const cached = await this.cache.getServerList();
    if (cached) return this.filterByRegion(cached);
    const list = await this.registry.list();
    await this.cache.setServerList(list);
    return this.filterByRegion(list);
  }

  private filterByRegion(list: ServerDescriptor[]): ServerDescriptor[] {
    const region = process.env.MAVIO_REGION;
    if (!region) return list;
    return list.filter((s) => {
      const tag = (s.metadata as { region?: string } | undefined)?.region;
      return !tag || tag === region;
    });
  }

  private async loadCapabilities(serverId: string): Promise<ServerCapabilities | null> {
    const cached = await this.cache.getCapabilities(serverId);
    if (cached) return cached;
    const fresh = await this.registry.latestCapabilities(serverId);
    if (fresh) await this.cache.setCapabilities(serverId, fresh);
    return fresh;
  }

  async handle(frame: MCPFrame, principal?: Principal, sessionId?: string): Promise<MCPFrame> {
    if (frame.method === "initialize") {
      const clientInfo = (frame.params as { clientInfo?: Record<string, unknown> } | undefined)?.clientInfo;
      if (sessionId && clientInfo) this.mcpSessions.setClientInfo(sessionId, clientInfo);
      const surface = await this.toolSurface(principal, sessionId);
      return {
        jsonrpc: "2.0",
        id: frame.id ?? null,
        result: {
          protocolVersion: "2024-11-05",
          serverInfo: { name: "mavio-mcp", version: "0.1.0-mvp" },
          capabilities: {
            tools: {},
            ...((await this.offersResources(principal)) ? { resources: { subscribe: Boolean(sessionId) } } : {}),
          },
          ...(surface === "meta" ? { instructions: META_SURFACE_INSTRUCTIONS } : {}),
        },
      };
    }

    if (frame.method === "ping") return { jsonrpc: "2.0", id: frame.id ?? null, result: {} };

    if (frame.method?.startsWith("resources/")) {
      try {
        const result = await this.handleResources(frame.method, (frame.params ?? {}) as { uri?: unknown }, principal, sessionId);
        return { jsonrpc: "2.0", id: frame.id ?? null, result };
      } catch (err) {
        return rpcErrorFrame(frame.id, err);
      }
    }

    if (frame.method === "tools/list") {
      const surface = await this.toolSurface(principal, sessionId);
      const tools = surface === "meta" ? metaToolDefinitions() : await this.listAllTools();
      return { jsonrpc: "2.0", id: frame.id ?? null, result: { tools } };
    }

    if (frame.method === "tools/call") {
      const params = (frame.params ?? {}) as { name?: string; arguments?: Record<string, unknown> };
      if (!params.name) return errorFrame(frame.id, -32602, "missing tool name");
      if (params.name.startsWith(META_TOOL_PREFIX) && !params.name.includes(".")) {
        return this.callMetaTool(frame, params.name, params.arguments ?? {}, principal, sessionId);
      }
      return this.callTool(frame, params.name, params.arguments ?? {}, principal, sessionId);
    }

    return errorFrame(frame.id, -32601, `method not supported: ${frame.method ?? "?"}`);
  }

  private async handleResources(method: string, params: { uri?: unknown }, principal?: Principal, sessionId?: string): Promise<unknown> {
    switch (method) {
      case "resources/list":
        return { resources: await this.resources.list(await this.loadServers(), principal, sessionId) };
      case "resources/templates/list":
        // An upstream template cannot be filled in inside an encoded URI.
        return { resourceTemplates: [] };
      case "resources/read":
        return this.resources.read(parseResourceUri(params.uri), principal, sessionId);
      case "resources/subscribe":
        await this.subscriptions.subscribe(parseResourceUri(params.uri), principal, sessionId);
        return {};
      case "resources/unsubscribe":
        await this.subscriptions.unsubscribe(parseResourceUri(params.uri), principal, sessionId);
        return {};
      default:
        throw new RpcError(-32601, `method not supported: ${method}`);
    }
  }

  private async offersResources(principal: Principal | undefined): Promise<boolean> {
    for (const s of await this.loadServers()) {
      if (resourceSettings(s) && (await this.resources.mayRead(principal, s))) return true;
    }
    return false;
  }

  /** Which tool list this caller gets (ADR-029). Tools can be called by name in either. */
  private async toolSurface(principal: Principal | undefined, sessionId?: string): Promise<"flat" | "meta"> {
    const session = sessionId ? this.mcpSessions.get(sessionId) : undefined;
    if (session?.toolSurface) return session.toolSurface;
    const overrides = this.routerConfig.toolSurfaceByPrincipal ?? {};
    const mode: ToolSurfaceMode =
      (principal && Object.hasOwn(overrides, principal.id) ? overrides[principal.id] : undefined) ??
      this.routerConfig.toolSurface ??
      "flat";
    let surface: "flat" | "meta";
    if (mode === "auto") {
      const visible = await this.listVisibleTools(principal);
      surface = visible.length > (this.routerConfig.metaThreshold ?? 64) ? "meta" : "flat";
    } else {
      surface = mode;
    }
    if (session) session.toolSurface = surface;
    return surface;
  }

  async invokeAndReturn(
    fqName: string,
    args: Record<string, unknown>,
    principal?: Principal,
    sessionId?: string,
  ): Promise<MCPFrame> {
    return this.callTool(
      { jsonrpc: "2.0", id: Date.now(), method: "tools/call", params: { name: fqName, arguments: args } },
      fqName,
      args,
      principal,
      sessionId,
    );
  }

  /**
   * ADR-030 Space gateway: tools the principal may actually invoke. Unlike
   * `tools/list` this is filtered by RBAC, Space grant scope and, for Space
   * principals, the effect ceiling — a tool is listed only if a call would pass.
   */
  async listVisibleTools(
    principal: Principal | undefined,
    filter: { server?: string } = {},
  ): Promise<VisibleTool[]> {
    const servers = (await this.loadServers()).filter((s) => !filter.server || s.id === filter.server);
    const out: VisibleTool[] = [];
    for (const s of servers) {
      if (s.approvalStatus && s.approvalStatus !== "approved") continue;
      const caps = await this.loadCapabilities(s.id);
      const metadata = s.metadata as Record<string, unknown> | undefined;
      for (const t of caps?.tools ?? []) {
        const effect = resolveToolEffect(t, metadata);
        if (!(await this.authorizeTool(principal, s, t.name, effect)).allowed) continue;
        out.push({
          name: `${s.id}.${t.name}`,
          server: s.id,
          tool: t.name,
          description: t.description,
          inputSchema: publicSchema(t.inputSchema),
          ...(t.outputSchema ? { outputSchema: publicSchema(t.outputSchema) } : {}),
          effect,
        });
      }
    }
    return out;
  }

  /** One visible tool by `serverId.toolName`, or null when hidden or unknown. */
  async describeVisibleTool(principal: Principal | undefined, fqName: string): Promise<VisibleTool | null> {
    const dot = fqName.indexOf(".");
    if (dot <= 0) return null;
    const tools = await this.listVisibleTools(principal, { server: fqName.slice(0, dot) });
    return tools.find((t) => t.name === fqName) ?? null;
  }

  private async listAllTools(): Promise<Array<ToolDefinition & { server: string }>> {
    const servers = await this.loadServers();
    const out: Array<ToolDefinition & { server: string }> = [];
    for (const s of servers) {
      const caps = await this.loadCapabilities(s.id);
      const metadata = s.metadata as Record<string, unknown> | undefined;
      for (const { outputSchema: _, ...t } of caps?.tools ?? []) {
        // MCP clients reject a result without structuredContent when an output
        // schema is listed, and the router returns text only.
        const effect = resolveToolEffect(t, metadata);
        out.push({
          ...t,
          name: `${s.id}.${t.name}`,
          server: s.id,
          annotations: annotationsForEffect(effect, t.annotations),
        });
      }
    }
    return out;
  }

  private async authorizeTool(
    principal: Principal | undefined,
    descriptor: ServerDescriptor,
    toolName: string,
    effect?: ToolEffect,
  ): Promise<{ allowed: boolean; reason?: string }> {
    if (!principal) return { allowed: false, reason: "no principal" };
    // ADR-030: a Space app is bounded by its grant before the user's own rights,
    // an administrator's included.
    const space = spaceContextOf(principal.attributes);
    if (space) {
      const scoped = spaceScopeAllows(space, descriptor.id, toolName);
      if (!scoped.allowed) return scoped;
      if (effect) {
        const ceiling = spaceEffectAllows(space, effect);
        if (!ceiling.allowed) return ceiling;
      }
    }
    if (principal.scopes.includes("*")) return { allowed: true };
    return this.policy.can(principal, Actions.ToolInvoke, {
      workspace: descriptor.workspaceId,
      project: descriptor.projectId,
      server: descriptor.id,
      tool: toolName,
      ...(effect ? { effect } : {}),
    });
  }

  /**
   * Live connectivity check for one account: opens the account's effective
   * transport (with the caller's credential injected), sends tools/list and
   * closes. Never throws for upstream failures; they come back as ok=false.
   */
  async probeAccount(
    principal: Principal | undefined,
    serverId: string,
    accountId?: string,
  ): Promise<AccountProbeResult> {
    const descriptor = await this.registry.get(serverId);
    const account = await this.registry.accounts.resolve(serverId, accountId);
    const base = { accountId: account.id };
    if (!account.enabled) return { ...base, ok: false, code: "disabled", error: `account ${account.label} is disabled` };

    let effective = withAccountOverrides(descriptor, account.transportOverrides);
    const upstream = await this.upstream.resolveForDispatch(principal, effective, account.id);
    if (upstream.kind === "credential_required") {
      return { ...base, ok: false, code: "credential_required", error: `connect ${upstream.label} for this account first` };
    }
    if (upstream.kind === "consent_required") {
      return { ...base, ok: false, code: "consent_required", error: `upstream consent required: ${upstream.providerId}` };
    }
    if (upstream.kind === "ready") effective = applyInjection(effective, upstream.injection);

    const started = Date.now();
    let session: Session | null = null;
    try {
      const reply = await withTimeout(
        (async () => {
          session = await this.transports.acquire(effective.transport, { owner: serverId });
          return session.send({ jsonrpc: "2.0", id: `probe-${started}`, method: "tools/list", params: {} });
        })(),
        PROBE_TIMEOUT_MS,
      );
      const latencyMs = Date.now() - started;
      if (reply.error) return { ...base, ok: false, code: "upstream_error", latencyMs, error: reply.error.message };
      const tools = (reply.result as { tools?: unknown[] } | undefined)?.tools ?? [];
      return { ...base, ok: true, latencyMs, toolCount: Array.isArray(tools) ? tools.length : 0 };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const timedOut = message.startsWith("timed out");
      return { ...base, ok: false, code: timedOut ? "timeout" : "transport_error", latencyMs: Date.now() - started, error: message };
    } finally {
      await (session as Session | null)?.close().catch(() => undefined);
    }
  }

  private discoveryDeps(principal: Principal | undefined): DiscoveryDeps {
    return {
      listServers: () => this.loadServers(),
      listAccounts: (id) => this.registry.accounts.list(id),
      loadCapabilities: (id) => this.loadCapabilities(id),
      canInvoke: async (d, tool, effect) => (await this.authorizeTool(principal, d, tool, effect)).allowed,
      isConnected: (d) => this.upstream.connectionStatus(principal, d),
      search: (q, opts) => this.searchTools(q, opts),
    };
  }

  /** ADR-029 meta-tools. Tool failures are results; only bad meta-tool calls are JSON-RPC errors. */
  private async callMetaTool(
    frame: MCPFrame,
    name: string,
    args: Record<string, unknown>,
    principal: Principal | undefined,
    sessionId?: string,
  ): Promise<MCPFrame> {
    if (name !== EXECUTE_TOOL.name && !isDiscoveryTool(name)) return errorFrame(frame.id, -32602, `Tool not found: ${name}`);
    let result: unknown;
    try {
      if (isDiscoveryTool(name)) {
        if (name === "mavio_search_tools") this.metrics.metaSearchTotal.inc();
        result = await runDiscoveryTool(name, this.discoveryDeps(principal), args);
      } else {
        result = await this.executeTools(args, principal, sessionId);
      }
    } catch (err) {
      if (err instanceof MetaToolArgumentError) {
        return errorFrame(frame.id, -32602, `Invalid arguments for ${name}: ${err.message}`);
      }
      throw err;
    }
    const capped = capResultText(JSON.stringify(result), this.maxResultChars);
    return {
      jsonrpc: "2.0",
      id: frame.id ?? null,
      result: { content: [{ type: "text", text: capped.text }], isError: false },
    };
  }

  /** `mavio_execute_tools`: a front end to `callTool`, so every step gets every check. */
  private async executeTools(
    args: Record<string, unknown>,
    principal: Principal | undefined,
    sessionId: string | undefined,
  ): Promise<unknown> {
    const req = parseExecuteArgs(args);
    const mode = req.compose ? "compose" : "batch";
    return withSpan(
      `mavio.meta.execute ${mode}`,
      () =>
        runExecutions(
          req,
          (tool, stepArgs, metaRun) => {
            this.metrics.metaExecuteSteps.inc({ mode });
            return this.callTool(
              { jsonrpc: "2.0", id: metaRun.step, method: "tools/call", params: { name: tool, arguments: stepArgs } },
              tool,
              stepArgs,
              principal,
              sessionId,
              { uncapped: true, metaRun },
            );
          },
          this.maxResultChars,
        ),
      { kind: SpanKind.INTERNAL, attributes: { "mavio.meta.mode": mode, "mavio.meta.steps": req.executions.length } },
    );
  }

  /** ADR-029: ranked tool search over the capability cache. */
  async searchTools(query: string, options: SearchOptions = {}): Promise<SearchHit[]> {
    const now = Date.now();
    if (!this.searchIndex || now - this.searchIndex.builtAt > SEARCH_INDEX_TTL_MS) {
      const entry = { builtAt: now, index: this.buildSearchIndex() };
      this.searchIndex = entry;
      entry.index.catch(() => {
        if (this.searchIndex === entry) this.searchIndex = null;
      });
    }
    const index = await this.searchIndex.index;
    return index.search(query, options);
  }

  private async buildSearchIndex(): Promise<ToolSearchIndex> {
    const servers = await this.loadServers();
    const entries: SearchableTool[] = [];
    for (const s of servers) {
      const caps = await this.loadCapabilities(s.id);
      const metadata = s.metadata as Record<string, unknown> | undefined;
      for (const t of caps?.tools ?? []) {
        entries.push({
          name: `${s.id}.${t.name}`,
          server: s.id,
          description: t.description ?? "",
          effect: resolveToolEffect(t, metadata),
        });
      }
    }
    return new ToolSearchIndex(entries);
  }

  private async callTool(
    frame: MCPFrame,
    fqName: string,
    args: Record<string, unknown>,
    principal?: Principal,
    sessionId?: string,
    options: CallOptions = {},
  ): Promise<MCPFrame> {
    const parsed = parseToolName(fqName);
    if (!parsed) {
      return errorFrame(frame.id, -32602, "tool name must be serverId.toolName or serverId@accountId.toolName");
    }
    const { serverId, toolName } = parsed;

    let descriptor: ServerDescriptor;
    try {
      descriptor = await this.registry.get(serverId);
    } catch (err) {
      if (err instanceof NotFoundError) return errorFrame(frame.id, -32001, err.message);
      throw err;
    }

    if (descriptor.approvalStatus && descriptor.approvalStatus !== "approved") {
      return errorFrame(frame.id, -32002, `server ${serverId} not approved (status=${descriptor.approvalStatus})`);
    }

    let account: ServerAccount;
    try {
      account = await this.registry.accounts.resolve(serverId, parsed.accountId);
    } catch (err) {
      if (err instanceof NotFoundError) return errorFrame(frame.id, -32001, err.message);
      throw err;
    }
    if (!account.enabled) {
      return errorFrame(frame.id, -32002, `account ${account.label} on ${serverId} is disabled`);
    }
    // Breaker and rate-limit state are per account so one account's failures
    // or traffic never throttle another account on the same server.
    const accountKey = `${serverId}@${account.id}`;
    let effective = withAccountOverrides(descriptor, account.transportOverrides);

    const caps = await this.loadCapabilities(serverId);
    const tool = caps?.tools?.find((t) => t.name === toolName);
    const effect = tool && resolveToolEffect(tool, descriptor.metadata as Record<string, unknown> | undefined);
    // ADR-030: says which app made the call; without it the row reads as a direct call by the user.
    const spaceCtx = spaceContextOf(principal?.attributes);
    const origin = {
      sessionId: sessionId ?? null,
      ...(spaceCtx ? { spaceAppId: spaceCtx.appId, spaceGrantId: spaceCtx.grantId } : {}),
      ...(options.metaRun ? { metaRunId: options.metaRun.id, metaStep: options.metaRun.step } : {}),
    };

    const decision = await this.authorizeTool(principal, descriptor, toolName, effect);
    if (!decision.allowed) {
      if (spaceCtx) this.metrics.spaceInvocations.inc({ app: spaceCtx.appId, outcome: "denied" });
      this.audit.log({
        actorId: principal?.id ?? null,
        actorType: principal?.type ?? null,
        action: "tool.invoke",
        resource: { server: serverId, tool: toolName },
        outcome: "denied",
        metadata: { ...origin, outcome: "denied", reason: decision.reason },
      });
      return errorFrame(frame.id, -32003, `authz denied: ${decision.reason}`);
    }
    if (!tool || !effect) return errorFrame(frame.id, -32001, `tool ${fqName} not found`);
    const schema = tool.inputSchema as Record<string, unknown>;

    const perServerRpm = Number(
      (descriptor.metadata as { rateLimitRpm?: number } | undefined)?.rateLimitRpm ?? 0,
    );
    if (perServerRpm > 0) {
      const scope = principal ? `${accountKey}:${principal.id}` : `${accountKey}:anon`;
      const result = await this.limiter.check(scope, perServerRpm, 60);
      if (!result.allowed) {
        this.metrics.rateLimitDenied.inc({ server: serverId, scope });
        return errorFrame(frame.id, -32011, `server rate limit exceeded (resetAt=${result.resetAt})`);
      }
    }

    // ADR-025: session-level pre-call check (limits + loop guard)
    if (sessionId) {
      const argsJson = JSON.stringify(args);
      const check = this.mcpSessions.preCall(sessionId, fqName, argsJson);
      if (!check.allowed) {
        this.audit.log({
          actorId: principal?.id ?? null,
          actorType: principal?.type ?? null,
          action: "tool.invoke",
          resource: { server: serverId, tool: toolName },
          outcome: "error",
          metadata: { ...origin, outcome: "session_limit", reason: check.message },
        });
        return errorFrame(frame.id, check.code, check.message);
      }
    }

    const upstream = await this.upstream.resolveForDispatch(principal, effective, account.id);
    if (upstream.kind === "credential_required") {
      return {
        jsonrpc: "2.0",
        id: frame.id ?? null,
        error: {
          code: -32021,
          message: `Connect to ${upstream.label} first. Open Servers → ${upstream.serverId} → Connect and add your credentials.`,
          data: { serverId: upstream.serverId, label: upstream.label },
        },
      };
    }
    if (upstream.kind === "consent_required") {
      return {
        jsonrpc: "2.0",
        id: frame.id ?? null,
        error: {
          code: -32020,
          message: `upstream consent required: ${upstream.providerId}`,
          data: { providerId: upstream.providerId, consentUrl: upstream.consentUrl },
        },
      };
    }
    if (upstream.kind === "ready") {
      effective = applyInjection(effective, upstream.injection);
    }

    const target = effective;
    const started = process.hrtime.bigint();
    let outcome: "ok" | "error" | "circuit_open" = "ok";
    // What the backend said, and what the caller got after plugins had their turn.
    let capturedDispatch = null as DispatchResult | null;
    let answered: DispatchResult | null = null;
    let capturedError: Error | null = null;
    const capture: DispatchCapture = {};
    let schemaDiff: SchemaDiff | null = null;
    let resultChars = 0;
    let truncated = false;
    try {
      const dispatched = await withSpan(
        `mavio.router.call ${serverId}.${toolName}`,
        () =>
          this.throughPlugins({ server: serverId, tool: toolName, arguments: args }, principal, async (finalArgs) => {
            capturedDispatch = await this.breaker.execute(
              accountKey,
              () => this.dispatchByKind(target, toolName, schema, finalArgs, capture, processScope(sessionId, principal)),
              // The backend was never called, so this must not cut it off for everyone else.
              isRequestBuildFailure,
            );
            return capturedDispatch;
          }),
        {
          kind: SpanKind.SERVER,
          attributes: {
            "mavio.server.id": serverId,
            "mavio.tool.name": toolName,
            "mavio.transport.kind": descriptor.transport.type,
            "mavio.principal.id": principal?.id,
          },
        },
      );
      answered = dispatched;
      outcome = dispatched.isError ? "error" : "ok";
      if (capturedDispatch?.isError) {
        this.metrics.upstreamErrors.inc({ server: serverId, kind: descriptor.transport.type });
      } else if (tool.outputSchema && dispatched.comparable && describesStatus(tool.outputSchema, dispatched.comparable.status)) {
        schemaDiff = diffAgainstSchema(tool.outputSchema, dispatched.comparable.value);
        if (schemaDiff) this.metrics.schemaDriftTotal.inc({ server: serverId, tool: toolName });
      }
      const fullText =
        typeof dispatched.result === "string"
          ? dispatched.result
          : JSON.stringify(dispatched.result) ?? "";
      const capped = capResultText(fullText, options.uncapped ? Number.POSITIVE_INFINITY : this.maxResultChars);
      resultChars = capped.totalChars;
      truncated = capped.truncated;
      if (truncated) this.metrics.resultTruncatedTotal.inc({ server: serverId });
      const clientResponse: MCPFrame = {
        jsonrpc: "2.0",
        id: frame.id ?? null,
        result: {
          content: [{ type: "text", text: capped.text }],
          isError: dispatched.isError,
        },
      };
      return clientResponse;
    } catch (err) {
      if (!isRequestBuildFailure(err) && !(err instanceof PluginError)) {
        this.metrics.upstreamErrors.inc({ server: serverId, kind: descriptor.transport.type });
      }
      capturedError = err instanceof Error ? err : new Error(String(err));
      if (err instanceof CircuitOpenError) {
        outcome = "circuit_open";
        return errorFrame(frame.id, -32010, err.message);
      }
      outcome = "error";
      const message = err instanceof Error ? err.message : String(err);
      if (isBadArguments(err)) return errorFrame(frame.id, -32602, `invalid arguments: ${message}`);
      return errorFrame(frame.id, -32000, `dispatch failed: ${message}`);
    } finally {
      const nsBig = process.hrtime.bigint() - started;
      const seconds = Number(nsBig) / 1e9;
      const latencyMs = Math.round(seconds * 1000);
      this.metrics.routerRequests.inc({ server: serverId, tool: toolName, outcome });
      this.metrics.routerDuration.observe({ server: serverId, tool: toolName, outcome }, seconds);
      this.metrics.breakerState.set(
        { server: serverId },
        this.worstBreakerState(serverId, accountKey),
      );
      if (spaceCtx) this.metrics.spaceInvocations.inc({ app: spaceCtx.appId, outcome });
      if (sessionId) {
        const responseJson = answered ? JSON.stringify(answered.result) ?? "" : "";
        this.mcpSessions.recordOutcome(sessionId, outcome !== "ok", responseJson.length);
      }
      this.audit.log({
        actorId: principal?.id ?? null,
        actorType: principal?.type ?? null,
        action: "tool.invoke",
        resource: { server: serverId, tool: toolName },
        outcome: outcome === "ok" ? "ok" : "error",
        metadata: { ...origin, outcome, durationMs: latencyMs, effect, resultChars, truncated },
      });
      // Trace capture: always-on for errors, opt-in (trace.enabled) for success.
      const traceEnabled =
        (descriptor.metadata as { trace?: { enabled?: boolean } } | undefined)?.trace?.enabled ??
        false;
      // Drift alone does not store a trace: the call succeeded, and keeping its
      // body is what trace.enabled opts in to. The metric always counts it.
      if (traceEnabled || capturedError || answered?.isError || capturedDispatch?.unreadable) {
        const failStage = failStageOf(capturedError, capturedDispatch, schemaDiff, answered);
        const hop: HopRecord = {
          stage: descriptor.transport.type,
          startedAt: new Date(Date.now() - latencyMs).toISOString(),
          durationMs: latencyMs,
          outcome: capturedError || answered?.isError ? "error" : "ok",
        };
        void this.traces
          .insert({
            principalId: principal?.id ?? null,
            workspaceId: descriptor.workspaceId,
            serverId,
            toolName,
            clientRequest: { args, ...origin },
            backendRequest: capturedDispatch?.backendRequest ?? capture.backendRequest ?? {},
            backendResponse: capturedDispatch?.backendResponse ?? (capturedError ? { error: capturedError.message } : {}),
            clientResponse: answered
              ? { result: answered.result, isError: answered.isError }
              : { error: capturedError?.message ?? "unknown" },
            hops: [hop],
            failStage,
            schemaDiff,
            nodeId: process.env.MAVIO_NODE_ID ?? null,
            latencyMs,
          })
          .catch((err: unknown) => this.traceFailures.record(err));
      }
    }
  }

  /**
   * Plugin middleware runs around the dispatch, inside authorization and outside
   * the circuit breaker: a plugin sees only allowed calls, and its own failures
   * never count against the backend.
   */
  private async throughPlugins(
    call: { server: string; tool: string; arguments: Record<string, unknown> },
    principal: Principal | undefined,
    dispatch: (args: Record<string, unknown>) => Promise<DispatchResult>,
  ): Promise<DispatchResult> {
    if (!this.plugins.intercepts) return dispatch(call.arguments);
    let dispatched: DispatchResult | undefined;
    let upstreamError: { err: unknown } | undefined;
    try {
      const outcome = await this.plugins.intercept(
        { ...call, principal: principal ? { id: principal.id, type: principal.type } : null },
        async (args) => {
          try {
            dispatched = await dispatch(args);
          } catch (err) {
            upstreamError = { err };
            throw err;
          }
          return { result: dispatched.result, isError: dispatched.isError };
        },
      );
      return { ...dispatched, result: outcome.result, isError: outcome.isError };
    } catch (err) {
      // An error that crossed to the plugin and back has lost its type.
      throw upstreamError ? upstreamError.err : err;
    }
  }

  /** The gauge has one series per server; an open breaker on any account must show. */
  private worstBreakerState(serverId: string, accountKey: string): number {
    const keys = this.breakerKeys.get(serverId) ?? new Set<string>();
    this.breakerKeys.set(serverId, keys.add(accountKey));
    return Math.max(...[...keys].map((k) => BREAKER_STATE_VALUE[this.breaker.snapshot(k)]));
  }

  private async dispatchByKind(
    descriptor: ServerDescriptor,
    toolName: string,
    schema: Record<string, unknown>,
    args: Record<string, unknown>,
    capture: DispatchCapture,
    scope?: string,
  ): Promise<DispatchResult> {
    const httpMeta = schema["x-mavio-http"] as { method: string; path: string } | undefined;
    const sqlMeta = schema["x-mavio-sql"] as
      | { kind: "select" | "count"; schema: string; table: string; columns?: string[]; filterable?: string[] }
      | undefined;
    const graphqlMeta = schema["x-mavio-graphql"] as
      | {
          operation: "query" | "mutation";
          field: string;
          args: Array<{ name: string; gqlType: string }>;
          returnType: string;
          selection?: string;
        }
      | undefined;

    if (descriptor.transport.type === "builtin") {
      return callBuiltinTool(this.builtinTools, toolName, args);
    }
    if (descriptor.transport.type === "http" && httpMeta) {
      return this.dispatchOpenApi(descriptor.transport, httpMeta, args, capture);
    }
    if (descriptor.transport.type === "sql" && sqlMeta) {
      const result = await this.sql.dispatch(descriptor.id, descriptor.transport, sqlMeta, args);
      return { result, isError: false };
    }
    const nosqlMeta = schema["x-mavio-nosql"] as NosqlMeta | undefined;
    if (nosqlMeta && ["mongodb", "redis", "kafka"].includes(descriptor.transport.type)) {
      const result = await this.nosql.dispatch(
        descriptor.id,
        descriptor.transport as Parameters<NosqlDispatcher["dispatch"]>[1],
        nosqlMeta,
        args,
      );
      return { result, isError: false };
    }
    if (descriptor.transport.type === "graphql" && graphqlMeta) {
      const result = (await this.graphql.dispatch(descriptor.transport, graphqlMeta, args)) as {
        errors?: unknown[];
      };
      return { result, isError: Array.isArray(result.errors) && result.errors.length > 0 };
    }
    return this.dispatchNativeMcp(descriptor, toolName, args, capture, scope);
  }

  private async dispatchOpenApi(
    transport: Extract<TransportDescriptor, { type: "http" }>,
    meta: { method: string; path: string },
    args: Record<string, unknown>,
    capture: DispatchCapture,
  ): Promise<DispatchResult> {
    const missing = missingPathParams(meta.path, args);
    if (missing.length > 0) throw new RequestBuildError(`missing path parameter(s): ${missing.join(", ")}`);
    let path = meta.path;
    const query = new URLSearchParams();
    const body = args["body"];
    for (const [k, v] of Object.entries(args)) {
      if (k === "body") continue;
      const placeholder = `{${k}}`;
      if (path.includes(placeholder)) {
        path = path.replace(placeholder, encodeURIComponent(String(v)));
      } else {
        query.append(k, String(v));
      }
    }
    const url = `${transport.baseUrl.replace(/\/$/, "")}${path}${query.toString() ? `?${query}` : ""}`;
    const contentType: Record<string, string> = body !== undefined ? { "content-type": "application/json" } : {};
    // Admin-set headers and the caller's own credential.
    // Lower-cased so "Authorization" and "authorization" cannot both be sent.
    const configured = Object.fromEntries(
      Object.entries({ ...transport.headers, ...bearerHeaderFromAuth(transport.auth) }).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const headers = { ...contentType, ...configured };
    // Any configured header can hold a secret under any name: record names only.
    capture.backendRequest = {
      method: meta.method,
      url,
      headers: { ...contentType, ...Object.fromEntries(Object.keys(configured).map((k) => [k, REDACTED])) },
      body,
    };
    const res = await request(url, {
      method: meta.method as "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
      headers: injectTraceHeaders(headers),
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.body.text();
    const json = parseJson(text);
    const parsed = json.ok ? json.value : text;
    const isError = res.statusCode >= 400;
    const claimsJson = /\bjson\b/i.test(String(res.headers?.["content-type"] ?? ""));
    return {
      result: parsed,
      isError,
      unreadable: !isError && claimsJson && text.trim() !== "" && !json.ok,
      ...(json.ok ? { comparable: { value: parsed, status: res.statusCode } } : {}),
      backendRequest: capture.backendRequest,
      backendResponse: { status: res.statusCode, headers: Object.fromEntries(Object.entries(res.headers ?? {})), body: parsed },
    };
  }

  private async dispatchNativeMcp(
    descriptor: ServerDescriptor,
    toolName: string,
    args: Record<string, unknown>,
    capture: DispatchCapture,
    scope?: string,
  ): Promise<DispatchResult> {
    capture.backendRequest = { method: "tools/call", params: { name: toolName, arguments: args } };
    let session: Session | undefined;
    try {
      session = await this.transports.acquire(descriptor.transport, { owner: descriptor.id, scope });
      const forwarded: MCPFrame = {
        jsonrpc: "2.0",
        id: Date.now(),
        method: "tools/call",
        params: { name: toolName, arguments: args },
      };
      const response = await session.send(forwarded);
      const result = response.result as { isError?: unknown; structuredContent?: unknown } | undefined;
      return {
        result: response.result ?? response.error,
        // A tool that failed upstream answers with a normal result marked isError.
        isError: Boolean(response.error) || result?.isError === true,
        ...(result?.structuredContent !== undefined ? { comparable: { value: result.structuredContent } } : {}),
        backendRequest: capture.backendRequest,
        backendResponse: response.error ? { error: response.error } : { result: response.result },
      };
    } finally {
      if (session) await session.close().catch(() => undefined);
    }
  }
}

export interface VisibleTool {
  name: string;
  server: string;
  tool: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
  effect: ToolEffect;
}

function metaToolDefinitions(): ToolDefinition[] {
  return [
    ...DISCOVERY_TOOLS.map((t) => ({ ...t, annotations: { readOnlyHint: true } })),
    { ...EXECUTE_TOOL, annotations: { readOnlyHint: false, destructiveHint: true } },
  ];
}

/** ADR-020: the first stage at which the call went wrong, or null when it did not. */
function failStageOf(
  error: Error | null,
  dispatched: DispatchResult | null,
  drift: SchemaDiff | null,
  answered: DispatchResult | null,
): FailStage | null {
  if (error) {
    if (isRequestBuildFailure(error) || (error instanceof PluginError && !dispatched)) return "transform_request";
    // Dispatch had returned, so the backend did its part.
    return dispatched ? "transform_response" : "backend";
  }
  if (dispatched?.isError) return "backend";
  // Only a plugin can turn a good answer, or no call at all, into an error.
  if (answered?.isError) return dispatched ? "transform_response" : "transform_request";
  if (dispatched?.unreadable) return "transform_response";
  return drift ? "schema_validate" : null;
}

/** An OpenAPI output schema belongs to one status; a 202 body need not look like the 200 one. */
function describesStatus(schema: Record<string, unknown>, status: number | undefined): boolean {
  const declared = schema["x-mavio-status"];
  return status === undefined || typeof declared !== "string" || declared === "2XX" || declared === String(status);
}

/** Placeholders in `path` that the call gives no value for. */
function missingPathParams(path: string, args: Record<string, unknown>): string[] {
  return [...path.matchAll(/\{([^{}]+)\}/g)]
    .map((m) => m[1]!)
    .filter((name) => args[name] === undefined || args[name] === null || args[name] === "");
}

function errorFrame(id: MCPFrame["id"], code: number, message: string): MCPFrame {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function parseJson(input: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(input) as unknown };
  } catch {
    return { ok: false };
  }
}
