/**
 * Client for Mavio Space (ADR-030): call MCP tools over plain HTTP on behalf of
 * a user. Uses only web standards, so it runs in browsers and Node.js 20+.
 */
export type SpaceEffect = "read" | "write" | "destructive";

export interface SpaceTool {
  /** `serverId.toolName` */
  name: string;
  server: string;
  tool: string;
  description?: string;
  effect: SpaceEffect;
}

export interface SpaceToolDetail extends SpaceTool {
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;
}

export interface SpaceToolResult {
  content: Array<{ type: string; text?: string } & Record<string, unknown>>;
  /** The tool ran and reported a failure. */
  isError: boolean;
}

export interface SpaceTokens {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

/** Any refusal by Mavio, or an upstream failure. `code` is the machine-readable reason. */
export class SpaceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "SpaceError";
  }
}

export interface SpaceClientOptions {
  /** Mavio server origin, e.g. `https://mavio.example.com`. */
  baseUrl: string;
  /**
   * Returns the access token. Called for every request; `refresh` is true after
   * Mavio rejected the previous token, and the request is then sent once more.
   */
  getToken: (opts: { refresh: boolean }) => string | Promise<string>;
  fetch?: typeof fetch;
}

export interface InvokeOptions {
  /** Makes a retry safe: the same key returns the first result for 24 hours. */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

export interface SpaceClient {
  tools: {
    list(opts?: { server?: string }): Promise<SpaceTool[]>;
    get(name: string): Promise<SpaceToolDetail>;
    invoke(name: string, args?: Record<string, unknown>, opts?: InvokeOptions): Promise<SpaceToolResult>;
  };
  /** OpenAPI 3.1 document for the tools this token may call. */
  openapi(): Promise<Record<string, unknown>>;
}

export function createSpaceClient(options: SpaceClientOptions): SpaceClient {
  const doFetch = options.fetch ?? globalThis.fetch;
  const base = `${options.baseUrl.replace(/\/+$/, "")}/space/v1`;

  async function send<T>(path: string, init: RequestInit = {}): Promise<T> {
    for (const refresh of [false, true]) {
      const token = await options.getToken({ refresh });
      const res = await doFetch(`${base}${path}`, {
        ...init,
        headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` },
      });
      // A 401 is decided before the tool runs, so sending it again is safe.
      if (res.status === 401 && !refresh) continue;
      return readJson<T>(res);
    }
    throw new Error("unreachable");
  }

  return {
    tools: {
      async list({ server } = {}) {
        const query = server ? `?server=${encodeURIComponent(server)}` : "";
        return (await send<{ tools: SpaceTool[] }>(`/tools${query}`)).tools;
      },
      get: (name) => send<SpaceToolDetail>(`/tools/${encodeURIComponent(name)}`),
      invoke: (name, args = {}, { idempotencyKey, signal } = {}) =>
        send<SpaceToolResult>(`/tools/${encodeURIComponent(name)}:invoke`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) },
          body: JSON.stringify(args),
          signal,
        }),
    },
    openapi: () => send<Record<string, unknown>>("/openapi.json"),
  };
}

/** Parses the JSON in a result's first text block. */
export function resultJson<T = unknown>(result: SpaceToolResult): T {
  const text = result.content.find((c) => c.type === "text")?.text;
  if (text === undefined) throw new Error("tool result has no text content");
  return JSON.parse(text) as T;
}

export interface PkcePair {
  /** Keep this until the code exchange; never put it in a URL. */
  verifier: string;
  challenge: string;
}

export async function createPkcePair(): Promise<PkcePair> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

/** Where to send the user's browser. Compare `state` on the way back. */
export function authorizeUrl(input: {
  baseUrl: string;
  clientId: string;
  redirectUri: string;
  scopes: string[];
  state: string;
  challenge: string;
}): string {
  const url = new URL(`${input.baseUrl.replace(/\/+$/, "")}/space/oauth/authorize`);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: input.scopes.join(" "),
    state: input.state,
    code_challenge: input.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

interface ClientAuth {
  baseUrl: string;
  clientId: string;
  /** Confidential apps only. Never ship it to a browser. */
  clientSecret?: string;
  fetch?: typeof fetch;
}

export function exchangeCode(input: ClientAuth & { code: string; redirectUri: string; verifier: string }): Promise<SpaceTokens> {
  return tokenRequest(input, {
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: input.redirectUri,
    code_verifier: input.verifier,
  });
}

/**
 * Refresh tokens rotate: store the new one before using the new access token.
 * Sending a used refresh token revokes every token of the user's consent.
 */
export function refreshTokens(input: ClientAuth & { refreshToken: string }): Promise<SpaceTokens> {
  return tokenRequest(input, { grant_type: "refresh_token", refresh_token: input.refreshToken });
}

/** App-only token, without a user. Confidential apps only. */
export function clientCredentials(input: ClientAuth & { clientSecret: string }): Promise<SpaceTokens> {
  return tokenRequest(input, { grant_type: "client_credentials" });
}

async function tokenRequest(auth: ClientAuth, params: Record<string, string>): Promise<SpaceTokens> {
  const body = new URLSearchParams({ ...params, client_id: auth.clientId });
  if (auth.clientSecret) body.set("client_secret", auth.clientSecret);
  const res = await (auth.fetch ?? globalThis.fetch)(`${auth.baseUrl.replace(/\/+$/, "")}/space/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  return readJson<SpaceTokens>(res);
}

async function readJson<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  if (res.ok && body !== undefined) return body as T;
  const err = (body ?? {}) as { error?: string; message?: string; error_description?: string; details?: unknown };
  throw new SpaceError(
    res.status,
    err.error ?? "unexpected_response",
    err.message ?? err.error_description ?? `Mavio answered with HTTP ${res.status}`,
    err.details,
  );
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
