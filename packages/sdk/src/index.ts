import type {
  MCPFrame,
  Principal,
  ServerCapabilities,
  ServerDescriptor,
  ToolDefinition,
  TransportDescriptor,
} from "@mavio/core";

/** 2.0.0: plugins run in their own process and declare what they need in package.json. */
export const MAVIO_API_VERSION = "2.0.0";

/**
 * What an administrator agrees to when enabling a plugin.
 * - `tool:intercept`: see, change and block tool calls and their results.
 * - `network`: open network connections.
 */
export type PluginPermission = "tool:intercept" | "network";

export interface PluginContributes {
  /** Names of the importers `activate` registers. */
  importers?: string[];
  /** Names of the middleware `activate` registers, in the order they run. */
  middleware?: string[];
}

/** The `mavio` field of a plugin's package.json. Read without running the plugin. */
export interface PluginManifest {
  /** Semver range of the plugin API, such as `^2.0.0`. */
  mavioApi: string;
  contributes?: PluginContributes;
  permissions?: PluginPermission[];
}

/** What a plugin's entry file exports, as `mavioPlugin` or as the default export. */
export interface PluginModule {
  activate: (ctx: PluginContext) => void | Promise<void>;
  deactivate?: () => void | Promise<void>;
}

/** Transports a plugin may return. None of them runs a program or reads a server secret. */
export type ImporterTransport = Extract<
  TransportDescriptor,
  { type: "http" | "graphql" | "sse" | "ws" | "streamable-http" }
>;

export interface ImporterBlueprint {
  serverName: string;
  serverVersion: string;
  transport: ImporterTransport;
  capabilities: ServerCapabilities;
}

export interface Importer<TInput = unknown> {
  readonly name: string;
  run(input: TInput): Promise<ImporterBlueprint>;
}

/** Everything here crosses a process boundary as JSON. */
export interface InterceptedCall {
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
  principal: { id: string; type: string } | null;
}

export interface CallOutcome {
  result: unknown;
  isError: boolean;
}

/**
 * Runs around a tool call that has passed authorization. Call `next` at most
 * once, with changed arguments if needed, or return without it to block the
 * call. Throwing fails the call.
 */
export type Middleware = (
  call: InterceptedCall,
  next: (args?: Record<string, unknown>) => Promise<CallOutcome>,
) => Promise<CallOutcome>;

/**
 * Upstream credential provider — knows how to obtain and refresh a
 * per-principal token for a specific SaaS or IdP (Slack, Notion, Keycloak, ...).
 * See ADR-018.
 */
export interface UpstreamCredential {
  accessToken: string;
  refreshToken?: string;
  tokenType?: string;
  scopes?: string[];
  expiresAt?: Date;
  issuer?: string;
  subject?: string;
}

export interface DispatchInjection {
  /** Env vars to overlay onto stdio transports. */
  env?: Record<string, string>;
  /** Headers to overlay onto http/sse/ws/graphql transports. */
  headers?: Record<string, string>;
}

export interface UpstreamProviderAuthorizeContext {
  principalId: string;
  state: string;
  returnTo: string;
  /** Absolute base URL of the Mavio server, e.g. https://mcp.example.com. */
  callbackBaseUrl: string;
}

export interface UpstreamProviderExchangeContext {
  principalId: string;
  code: string;
  state: string;
  callbackBaseUrl: string;
}

export interface UpstreamCredentialProvider {
  readonly id: string;
  /**
   * Build the URL the user's browser must be sent to in order to grant
   * consent. `authorize()` returns null when the provider mints tokens
   * without a browser round-trip (e.g. RFC 8693 token-exchange from an
   * existing session — `mint()` is used instead).
   */
  authorize(ctx: UpstreamProviderAuthorizeContext): Promise<{ url: string } | null>;
  exchange?(ctx: UpstreamProviderExchangeContext): Promise<UpstreamCredential>;
  /**
   * Non-interactive mint path — used by token-exchange providers that can
   * produce a downstream token from an existing subject token attached to
   * the caller's Mavio session.
   */
  mint?(input: { principalId: string; subjectToken?: string }): Promise<UpstreamCredential>;
  refresh(token: UpstreamCredential): Promise<UpstreamCredential>;
  revoke?(token: UpstreamCredential): Promise<void>;
  /** How the resolved token attaches to an outbound dispatch. */
  inject(token: UpstreamCredential): DispatchInjection;
}

export interface PluginLogger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface PluginContext {
  readonly mavioApi: string;
  readonly log: PluginLogger;
  /** `plugins.config.<package name>` from mavio.config.yaml. */
  readonly config: Readonly<Record<string, unknown>>;
  registerImporter(importer: Importer): void;
  registerMiddleware(name: string, middleware: Middleware): void;
}

export type {
  MCPFrame,
  Principal,
  ServerCapabilities,
  ServerDescriptor,
  ToolDefinition,
  TransportDescriptor,
};
