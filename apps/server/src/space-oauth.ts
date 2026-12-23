import { createHash, timingSafeEqual } from "node:crypto";
import type { SpaceApp, SpaceRepository } from "@mavio/registry";
import { SpaceScopeError, effectiveAppScopes } from "@mavio/registry";

/**
 * ADR-030 item 3: OAuth 2.1 authorization server for Mavio Space apps.
 * Grants supported: authorization_code (PKCE S256 required), refresh_token
 * (rotating, reuse revokes the grant's tokens), client_credentials
 * (confidential apps only). No implicit, no password grant.
 */

export interface SpaceOAuthConfig {
  accessTokenTtl: number;
  refreshTokenTtl: number;
  codeTtl: number;
}

export function spaceOAuthConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SpaceOAuthConfig {
  const num = (v: string | undefined, d: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : d;
  };
  return {
    accessTokenTtl: num(env.MAVIO_SPACE_ACCESS_TTL, 900),
    refreshTokenTtl: num(env.MAVIO_SPACE_REFRESH_TTL, 30 * 24 * 3600),
    codeTtl: num(env.MAVIO_SPACE_CODE_TTL, 60),
  };
}

/** RFC 6749 error, rendered as `{ error, error_description }`. */
export class OAuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

const VERIFIER_RE = /^[A-Za-z0-9\-._~]{43,128}$/;
const CHALLENGE_RE = /^[A-Za-z0-9_-]{43}$/;

export function pkceChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function verifyPkce(verifier: string | undefined, challenge: string): boolean {
  if (!verifier || !VERIFIER_RE.test(verifier)) return false;
  const a = Buffer.from(pkceChallengeS256(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function parseScope(scope: string | undefined): string[] {
  return (scope ?? "").split(/\s+/).filter((s) => s.length > 0);
}

/** Exact match only (ADR-030 guardrail). */
export function redirectUriAllowed(app: SpaceApp, uri: string | undefined): uri is string {
  return typeof uri === "string" && app.redirectUris.includes(uri);
}

export function buildRedirect(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, v);
  return url.toString();
}

export interface AuthorizeRequest {
  response_type?: string;
  client_id?: string;
  redirect_uri?: string;
  scope?: string;
  state?: string;
  code_challenge?: string;
  code_challenge_method?: string;
}

export interface ConsentUser {
  id: string;
  workspaceId: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

export interface ClientCredentials {
  clientId?: string;
  clientSecret?: string;
}

/** Reads client credentials from HTTP Basic or the form body. */
export function clientCredentialsFrom(
  authorization: string | undefined,
  body: { client_id?: string; client_secret?: string },
): ClientCredentials {
  const m = authorization?.match(/^Basic\s+(.+)$/i);
  if (m?.[1]) {
    const decoded = Buffer.from(m[1], "base64").toString("utf8");
    const i = decoded.indexOf(":");
    if (i > 0) {
      return {
        clientId: decodeURIComponent(decoded.slice(0, i)),
        clientSecret: decodeURIComponent(decoded.slice(i + 1)),
      };
    }
  }
  return { clientId: body.client_id, clientSecret: body.client_secret };
}

export class SpaceOAuthService {
  constructor(
    private readonly repo: SpaceRepository,
    private readonly cfg: SpaceOAuthConfig,
  ) {}

  /**
   * Validates an authorize request. Errors that must not redirect (unknown
   * client, bad redirect_uri) throw; the rest return a redirect error so the
   * app can show it (RFC 6749 §4.1.2.1).
   */
  async validateAuthorize(
    q: AuthorizeRequest,
    user: ConsentUser,
  ): Promise<{ app: SpaceApp; redirectUri: string; scopes: string[]; codeChallenge: string } | { redirectError: string }> {
    const app = await this.loadApp(q.client_id);
    if (!redirectUriAllowed(app, q.redirect_uri)) {
      throw new OAuthError("invalid_request", "redirect_uri does not match a registered URI");
    }
    const redirectUri = q.redirect_uri;
    const fail = (error: string, description: string) => ({
      redirectError: buildRedirect(redirectUri, { error, error_description: description, state: q.state }),
    });
    if (q.response_type !== "code") return fail("unsupported_response_type", "only response_type=code is supported");
    if (q.code_challenge_method !== "S256" || !q.code_challenge || !CHALLENGE_RE.test(q.code_challenge)) {
      return fail("invalid_request", "PKCE with code_challenge_method=S256 is required");
    }
    if (app.status !== "active") return fail("unauthorized_client", "app is suspended");
    if (app.workspaceId !== user.workspaceId) return fail("access_denied", "app belongs to another workspace");
    const scopes = parseScope(q.scope);
    if (scopes.length === 0) return fail("invalid_scope", "scope is required");
    for (const s of scopes) {
      if (!app.allowedScopes.includes(s)) return fail("invalid_scope", `scope not allowed for app: ${s}`);
      if (s === "effect:destructive" && app.requiresApproval) {
        return fail("invalid_scope", "effect:destructive requires admin approval of the app");
      }
    }
    return { app, redirectUri, scopes, codeChallenge: q.code_challenge };
  }

  /** User approved: record the grant and return the redirect carrying the code. */
  async approve(q: AuthorizeRequest, user: ConsentUser): Promise<string> {
    const v = await this.validateAuthorize(q, user);
    if ("redirectError" in v) return v.redirectError;
    let grantId: string;
    try {
      grantId = (await this.repo.grant(v.app.id, user.id, v.scopes)).id;
    } catch (err) {
      if (err instanceof SpaceScopeError) {
        return buildRedirect(v.redirectUri, { error: "invalid_scope", error_description: err.message, state: q.state });
      }
      throw err;
    }
    const code = await this.repo.createAuthCode({
      grantId,
      redirectUri: v.redirectUri,
      codeChallenge: v.codeChallenge,
      ttlSeconds: this.cfg.codeTtl,
    });
    return buildRedirect(v.redirectUri, { code, state: q.state });
  }

  async deny(q: AuthorizeRequest, user: ConsentUser): Promise<string> {
    const v = await this.validateAuthorize(q, user);
    if ("redirectError" in v) return v.redirectError;
    return buildRedirect(v.redirectUri, { error: "access_denied", error_description: "user denied consent", state: q.state });
  }

  async token(
    body: Record<string, string | undefined>,
    creds: ClientCredentials,
  ): Promise<TokenResponse> {
    switch (body.grant_type) {
      case "authorization_code":
        return this.exchangeCode(body, creds);
      case "refresh_token":
        return this.refresh(body, creds);
      case "client_credentials":
        return this.clientCredentials(creds);
      default:
        throw new OAuthError("unsupported_grant_type", `unsupported grant_type: ${body.grant_type ?? "(none)"}`);
    }
  }

  async revoke(token: string | undefined, creds: ClientCredentials): Promise<void> {
    const app = await this.authenticateClient(creds);
    // RFC 7009 §2.2: unknown tokens are not an error.
    if (token) await this.repo.revokeAnyToken(token, app.id);
  }

  private async exchangeCode(body: Record<string, string | undefined>, creds: ClientCredentials): Promise<TokenResponse> {
    const app = await this.authenticateClient(creds);
    if (!body.code) throw new OAuthError("invalid_request", "code is required");
    const redeemed = await this.repo.consumeAuthCode(body.code);
    if (!redeemed || redeemed.appId !== app.id) throw new OAuthError("invalid_grant", "code is invalid, expired or already used");
    if (body.redirect_uri !== redeemed.redirectUri) throw new OAuthError("invalid_grant", "redirect_uri mismatch");
    if (!verifyPkce(body.code_verifier, redeemed.codeChallenge)) {
      await this.repo.revokeTokensForGrant(redeemed.grantId);
      throw new OAuthError("invalid_grant", "PKCE verification failed");
    }
    if (app.status !== "active") throw new OAuthError("unauthorized_client", "app is suspended");
    return this.issueForGrant(redeemed.grantId, redeemed.scopes);
  }

  private async refresh(body: Record<string, string | undefined>, creds: ClientCredentials): Promise<TokenResponse> {
    const app = await this.authenticateClient(creds);
    if (!body.refresh_token) throw new OAuthError("invalid_request", "refresh_token is required");
    if (app.status !== "active") throw new OAuthError("unauthorized_client", "app is suspended");
    const r = await this.repo.rotateRefreshToken(body.refresh_token, app.id);
    if (!r) throw new OAuthError("invalid_grant", "refresh_token is invalid or expired");
    if ("reuse" in r) throw new OAuthError("invalid_grant", "refresh_token reuse detected; grant tokens revoked");
    const grant = (await this.repo.listGrantsForApp(app.id)).find((g) => g.id === r.grantId);
    if (!grant) throw new OAuthError("invalid_grant", "grant was revoked");
    return this.issueForGrant(grant.id, grant.scopes);
  }

  private async clientCredentials(creds: ClientCredentials): Promise<TokenResponse> {
    const app = await this.authenticateClient(creds);
    if (app.type !== "confidential") throw new OAuthError("unauthorized_client", "client_credentials requires a confidential app");
    if (app.status !== "active") throw new OAuthError("unauthorized_client", "app is suspended");
    const t = await this.repo.issueAppToken(app.id, this.cfg.accessTokenTtl);
    return { access_token: t.token, token_type: "Bearer", expires_in: this.cfg.accessTokenTtl, scope: effectiveAppScopes(app.allowedScopes, app.requiresApproval).join(" ") };
  }

  private async issueForGrant(grantId: string, scopes: string[]): Promise<TokenResponse> {
    const access = await this.repo.issueUserToken(grantId, this.cfg.accessTokenTtl);
    const refresh = await this.repo.issueRefreshToken(grantId, this.cfg.refreshTokenTtl);
    return {
      access_token: access.token,
      token_type: "Bearer",
      expires_in: this.cfg.accessTokenTtl,
      refresh_token: refresh,
      scope: scopes.join(" "),
    };
  }

  /** Confidential apps must present a valid secret; public apps must not have one. */
  private async authenticateClient(creds: ClientCredentials): Promise<SpaceApp> {
    const app = await this.loadApp(creds.clientId, 401);
    if (app.type === "confidential") {
      if (!creds.clientSecret || !(await this.repo.verifySecret(app.id, creds.clientSecret))) {
        throw new OAuthError("invalid_client", "client authentication failed", 401);
      }
    }
    return app;
  }

  private async loadApp(clientId: string | undefined, status = 400): Promise<SpaceApp> {
    if (!clientId) throw new OAuthError("invalid_client", "client_id is required", status);
    try {
      return await this.repo.getApp(clientId);
    } catch {
      throw new OAuthError("invalid_client", "unknown client_id", status);
    }
  }
}
