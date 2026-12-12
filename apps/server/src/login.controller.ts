import { Controller, Get, Inject, Param, Post, Query, Req, Res } from "@nestjs/common";
import { authMode, singleUserPrincipal } from "./auth-mode.js";
import type { Request, Response } from "express";
import * as oidc from "openid-client";
import { parseCookie, stringifySetCookie } from "cookie";
import type { Principal } from "@mavio/core";
import { RbacRepository } from "@mavio/registry";
import { OIDC_PROVIDER_REPO } from "./auth.module.js";
import { OidcClientCache } from "./oidc-client.cache.js";
import { SessionStore } from "./session.store.js";
import { OIDC_CLIENT_CACHE, SESSION_STORE, SESSION_TTL } from "./session.module.js";
import { RBAC_REPO } from "./rbac.module.js";
import { AuditService, clientIp } from "./audit.module.js";
import { OidcPolicyService } from "./oidc-policy.service.js";
import { admit } from "./oidc-admission.js";
import type { PrincipalUpstreamCredentialsRepository } from "@mavio/upstream-auth";
import { UPSTREAM_CREDS_REPO } from "./upstream-auth.tokens.js";

const COOKIE_NAME = "mavio_sid";

@Controller("auth")
export class LoginController {
  constructor(
    @Inject(OIDC_CLIENT_CACHE) private readonly clients: OidcClientCache,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
    @Inject(SESSION_TTL) private readonly ttlSeconds: number,
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    @Inject(UPSTREAM_CREDS_REPO)
    private readonly upstreamRepo: PrincipalUpstreamCredentialsRepository,
    private readonly audit: AuditService,
    private readonly policies: OidcPolicyService,
  ) {}

  @Get(":providerId/login")
  async login(
    @Param("providerId") providerId: string,
    @Query("return_to") returnTo: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    let provider: Awaited<ReturnType<OidcClientCache["getProvider"]>>;
    let client: Awaited<ReturnType<OidcClientCache["getClient"]>>;
    try {
      provider = await this.clients.getProvider(providerId);
      if (!provider.enabled) throw new Error("provider not enabled");
      client = await this.clients.getClient(provider);
    } catch (err) {
      console.warn(`[oidc] login ${providerId} unavailable:`, err instanceof Error ? err.message : err);
      res.redirect(302, consoleUrl("/login?error=provider_unavailable"));
      return;
    }
    const hd = this.policies.hdHintFor(providerId);

    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);

    await this.sessions.saveState({
      providerId,
      codeVerifier,
      nonce,
      state,
      returnTo: safeReturnTo(returnTo),
    });

    const url = oidc.buildAuthorizationUrl(client, {
      redirect_uri: provider.redirectUri,
      scope: provider.scopes.join(" "),
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      ...(hd ? { hd } : {}),
    });
    res.redirect(302, url.href);
  }

  @Get(":providerId/callback")
  async callback(
    @Param("providerId") providerId: string,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const fail = (code: LoginErrorCode, detail?: unknown): void => {
      if (detail !== undefined) {
        console.warn(`[oidc] callback ${providerId} failed (${code}):`, detail instanceof Error ? detail.message : detail);
      }
      res.redirect(302, consoleUrl(`/login?error=${code}`));
    };

    let provider: Awaited<ReturnType<OidcClientCache["getProvider"]>>;
    let client: Awaited<ReturnType<OidcClientCache["getClient"]>>;
    try {
      provider = await this.clients.getProvider(providerId);
      client = await this.clients.getClient(provider);
    } catch (err) {
      fail("provider_unavailable", err);
      return;
    }
    // v6 takes the full callback URL; rebuild it from the registered redirect URI + inbound query.
    const callbackUrl = new URL(provider.redirectUri);
    callbackUrl.search = new URL(req.originalUrl, "http://localhost").search;
    const params = {
      state: callbackUrl.searchParams.get("state") ?? undefined,
      error: callbackUrl.searchParams.get("error") ?? undefined,
      error_description: callbackUrl.searchParams.get("error_description") ?? undefined,
    };

    // The IdP sent the user back with an error, e.g. they cancelled consent.
    if (params.error) {
      fail(params.error === "access_denied" ? "access_denied" : "idp_error", `${params.error} ${params.error_description ?? ""}`);
      return;
    }
    if (!params.state) {
      fail("state_invalid", "missing state");
      return;
    }
    const stored = await this.sessions.consumeState(params.state);
    if (!stored || stored.providerId !== providerId) {
      fail("state_invalid", "state mismatch or expired");
      return;
    }

    let tokenSet: Awaited<ReturnType<typeof oidc.authorizationCodeGrant>>;
    try {
      tokenSet = await oidc.authorizationCodeGrant(client, callbackUrl, {
        expectedState: stored.state,
        expectedNonce: stored.nonce,
        pkceCodeVerifier: stored.codeVerifier,
      });
    } catch (err) {
      fail("token_exchange_failed", err);
      return;
    }

    const claims = tokenSet.claims();
    if (!claims) {
      fail("token_exchange_failed", "no id_token claims");
      return;
    }

    // ADR-031: decide admission before anything is created. A denied sign-in
    // leaves no principal, role or session behind.
    const admission = admit(
      claims as Record<string, unknown>,
      this.policies.policyFor(providerId),
      this.policies.admins(),
      this.policies.fallbackRole(),
    );
    if (!admission.ok) {
      this.audit.log({
        actorId: null,
        actorType: null,
        action: "auth.oidc.login",
        resource: { providerId },
        outcome: "denied",
        metadata: { reason: admission.reason, email: admission.email },
        ip: clientIp(req),
      });
      fail(admission.reason);
      return;
    }

    const principalId = `oidc:${providerId}:${claims.sub}`;
    const email = admission.email;
    const displayName =
      (typeof claims.name === "string" && claims.name) ||
      (typeof claims.preferred_username === "string" && claims.preferred_username) ||
      email ||
      principalId;
    const workspaceId = "default";

    const { created } = await this.rbac.ensurePrincipal({
      id: principalId,
      type: "user",
      displayName,
      workspaceId,
    });
    // Re-synced on every sign-in: adding or removing an admin email in YAML
    // takes effect on that person's next sign-in. Manual grants are untouched.
    let roleChanged = false;
    try {
      roleChanged = await this.rbac.syncPolicyRole(principalId, workspaceId, admission.role);
    } catch (err) {
      // Fail closed: a stale admin role must not survive a failed sync.
      console.error(`[oidc] policy role sync failed for ${principalId}: ${err instanceof Error ? err.message : String(err)}`);
      this.audit.log({
        actorId: principalId,
        actorType: "user",
        action: "auth.oidc.login",
        resource: { providerId },
        outcome: "error",
        metadata: { reason: "role_sync_failed", email },
        ip: clientIp(req),
      });
      fail("role_sync_failed");
      return;
    }

    const sid = await this.sessions.create({
      principalId,
      providerId,
      workspaceId,
      email,
      displayName,
    });

    // Capture the IdP access + refresh tokens so token-exchange providers
    // (Keycloak, KrakenD) can mint audience-restricted downstream tokens on
    // behalf of this user. Stored under a fixed synthetic provider id so the
    // subject-token resolver finds it regardless of which OIDC provider the
    // user picked.
    if (tokenSet.access_token) {
      const subjectProviderId =
        process.env.MAVIO_TOKENX_SUBJECT_PROVIDER_ID ?? "mavio-session";
      try {
        await this.upstreamRepo.put({
          principalId,
          providerId: subjectProviderId,
          accessToken: tokenSet.access_token,
          refreshToken: tokenSet.refresh_token,
          tokenType: tokenSet.token_type ?? "Bearer",
          scopes: provider.scopes,
          expiresAt: tokenSet.expires_in
            ? new Date(Date.now() + tokenSet.expires_in * 1000)
            : undefined,
          issuer: provider.issuerUrl,
          subject: claims.sub,
        });
      } catch (err) {
        console.warn(
          `[oidc] failed to persist IdP subject token for ${principalId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
    this.audit.log({
      actorId: principalId,
      actorType: "user",
      action: "auth.login",
      resource: { providerId },
      outcome: "ok",
      metadata: { created, email, role: admission.role ?? null, roleSource: admission.roleSource, roleChanged },
      ip: clientIp(req),
    });

    res.setHeader(
      "set-cookie",
      stringifySetCookie({
        name: COOKIE_NAME,
        value: sid,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: this.ttlSeconds,
      }),
    );
    res.redirect(302, consoleUrl(stored.returnTo));
  }

  @Post("logout")
  async logout(@Req() req: Request, @Res() res: Response): Promise<void> {
    const sid = readSidCookie(req);
    let principalId: string | null = null;
    if (sid) {
      const data = await this.sessions.read(sid);
      principalId = data?.principalId ?? null;
      await this.sessions.destroy(sid);
    }
    this.audit.log({
      actorId: principalId,
      actorType: principalId ? "user" : null,
      action: "auth.logout",
      outcome: "ok",
      ip: clientIp(req),
    });
    res.setHeader(
      "set-cookie",
      stringifySetCookie({
        name: COOKIE_NAME,
        value: "",
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      }),
    );
    res.status(204).end();
  }

  @Get("me")
  async me(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (authMode() === "single") {
      res.json({ principal: singleUserPrincipal(), displayName: "Owner", providerId: "single-user", expiresAt: null, authMode: "single" });
      return;
    }
    const sid = readSidCookie(req);
    if (!sid) {
      res.status(401).json({ error: "no session" });
      return;
    }
    const data = await this.sessions.read(sid);
    if (!data) {
      res.status(401).json({ error: "session expired" });
      return;
    }
    const principal: Principal = {
      id: data.principalId,
      type: "user",
      workspaceId: data.workspaceId,
      scopes: [],
    };
    res.json({
      principal,
      email: data.email,
      displayName: data.displayName,
      providerId: data.providerId,
      expiresAt: data.expiresAt,
      authMode: "multi",
    });
  }
}

/** Codes the console's sign-in page knows how to explain. */
export type LoginErrorCode =
  | "missing_subject"
  | "email_unverified"
  | "domain_not_allowed"
  | "role_sync_failed"
  | "access_denied"
  | "idp_error"
  | "state_invalid"
  | "token_exchange_failed"
  | "provider_unavailable";

/**
 * Absolute URL on the web console when `MAVIO_WEB_URL` is set (console and API
 * on different origins), else the bare path. `path` is always a safe relative path.
 */
export function consoleUrl(path: string, env: NodeJS.ProcessEnv = process.env): string {
  const base = env.MAVIO_WEB_URL;
  if (!base) return path;
  try {
    return new URL(path, new URL(base).origin).toString();
  } catch {
    return path;
  }
}

function readSidCookie(req: Request): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const cookies = parseCookie(header);
  return cookies[COOKIE_NAME];
}

function safeReturnTo(input: string | undefined): string {
  if (!input) return "/";
  if (input.startsWith("/") && !input.startsWith("//")) return input;
  return "/";
}
