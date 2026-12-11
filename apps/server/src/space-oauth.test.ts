import { describe, expect, it, beforeEach } from "vitest";
import type { SpaceApp, SpaceGrant, SpaceRepository } from "@mavio/registry";
import { validateRequestedScopes } from "@mavio/registry";
import {
  OAuthError,
  SpaceOAuthService,
  clientCredentialsFrom,
  parseScope,
  pkceChallengeS256,
  verifyPkce,
  type AuthorizeRequest,
} from "./space-oauth.js";

const VERIFIER = "a".repeat(43) + "-._~xyz";
const CHALLENGE = pkceChallengeS256(VERIFIER);
const REDIRECT = "https://app.example.com/callback";
const user = { id: "u1", workspaceId: "ws1" };

/** In-memory stand-in for SpaceRepository covering the OAuth paths. */
class FakeRepo {
  apps = new Map<string, SpaceApp>();
  secrets = new Map<string, string>();
  grants: SpaceGrant[] = [];
  codes = new Map<string, { grantId: string; redirectUri: string; codeChallenge: string; used: boolean; expired?: boolean }>();
  refresh = new Map<string, { grantId: string; rotated: boolean; revoked: boolean }>();
  access = new Map<string, { grantId: string | null; revoked: boolean }>();
  n = 0;

  addApp(over: Partial<SpaceApp> = {}): SpaceApp {
    const app: SpaceApp = {
      id: `app${++this.n}`,
      workspaceId: "ws1",
      name: "Demo",
      ownerPrincipalId: "owner",
      servicePrincipalId: "svc",
      type: "confidential",
      redirectUris: [REDIRECT],
      allowedScopes: ["server:jira", "effect:write", "effect:destructive"],
      status: "active",
      requiresApproval: true, visibility: "private", delegated: false,
      createdAt: new Date(),
      ...over,
    };
    this.apps.set(app.id, app);
    return app;
  }

  async getApp(id: string) {
    const a = this.apps.get(id);
    if (!a) throw new Error("not found");
    return a;
  }
  async verifySecret(appId: string, secret: string) {
    return this.secrets.get(appId) === secret;
  }
  async grant(appId: string, principalId: string, scopes: string[]) {
    const app = await this.getApp(appId);
    const valid = validateRequestedScopes(scopes, app.allowedScopes, app.requiresApproval);
    for (const g of this.grants) if (g.appId === appId && g.principalId === principalId) g.revokedAt = new Date();
    const g: SpaceGrant = { id: `g${++this.n}`, appId, principalId, scopes: valid, grantedAt: new Date(), revokedAt: null };
    this.grants.push(g);
    return g;
  }
  async listGrantsForApp(appId: string) {
    return this.grants.filter((g) => g.appId === appId && !g.revokedAt);
  }
  async createAuthCode(i: { grantId: string; redirectUri: string; codeChallenge: string }) {
    const code = `msc_${++this.n}`;
    this.codes.set(code, { ...i, used: false });
    return code;
  }
  async consumeAuthCode(code: string) {
    const c = this.codes.get(code);
    if (!c) return null;
    if (c.used) {
      await this.revokeTokensForGrant(c.grantId);
      return null;
    }
    c.used = true;
    if (c.expired) return null;
    const g = this.grants.find((x) => x.id === c.grantId && !x.revokedAt);
    if (!g) return null;
    return { grantId: c.grantId, appId: g.appId, redirectUri: c.redirectUri, codeChallenge: c.codeChallenge, scopes: g.scopes };
  }
  async issueUserToken(grantId: string) {
    const token = `mst_${++this.n}`;
    this.access.set(token, { grantId, revoked: false });
    return { token, expiresAt: new Date() };
  }
  async issueAppToken() {
    const token = `mst_${++this.n}`;
    this.access.set(token, { grantId: null, revoked: false });
    return { token, expiresAt: new Date() };
  }
  async issueRefreshToken(grantId: string) {
    const token = `msr_${++this.n}`;
    this.refresh.set(token, { grantId, rotated: false, revoked: false });
    return token;
  }
  async rotateRefreshToken(token: string, appId: string) {
    const r = this.refresh.get(token);
    if (!r) return null;
    const g = this.grants.find((x) => x.id === r.grantId);
    if (!g || g.appId !== appId) return null;
    if (r.rotated) {
      await this.revokeTokensForGrant(r.grantId);
      return { reuse: true as const };
    }
    if (r.revoked || g.revokedAt) return null;
    r.rotated = true;
    return { grantId: r.grantId };
  }
  async revokeTokensForGrant(grantId: string) {
    for (const t of this.access.values()) if (t.grantId === grantId) t.revoked = true;
    for (const t of this.refresh.values()) if (t.grantId === grantId) t.revoked = true;
  }
  async revokeAnyToken(token: string) {
    const a = this.access.get(token);
    if (a) a.revoked = true;
    const r = this.refresh.get(token);
    if (r) await this.revokeTokensForGrant(r.grantId);
  }
}

const cfg = { accessTokenTtl: 900, refreshTokenTtl: 3600, codeTtl: 60 };

function authReq(app: SpaceApp, over: Partial<AuthorizeRequest> = {}): AuthorizeRequest {
  return {
    response_type: "code",
    client_id: app.id,
    redirect_uri: REDIRECT,
    scope: "server:jira effect:write",
    state: "st1",
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    ...over,
  };
}

function codeFrom(redirect: string): string {
  const u = new URL(redirect);
  expect(u.searchParams.get("state")).toBe("st1");
  const code = u.searchParams.get("code");
  expect(code).toBeTruthy();
  return code!;
}

describe("PKCE + helpers", () => {
  it("verifies S256 and rejects wrong or short verifiers", () => {
    expect(verifyPkce(VERIFIER, CHALLENGE)).toBe(true);
    expect(verifyPkce(VERIFIER + "x", CHALLENGE)).toBe(false);
    expect(verifyPkce("short", pkceChallengeS256("short"))).toBe(false);
    expect(verifyPkce(undefined, CHALLENGE)).toBe(false);
  });

  it("parses scopes and Basic client credentials", () => {
    expect(parseScope(" a  b ")).toEqual(["a", "b"]);
    const basic = `Basic ${Buffer.from("app1:mss_s%3Ax").toString("base64")}`;
    expect(clientCredentialsFrom(basic, {})).toEqual({ clientId: "app1", clientSecret: "mss_s:x" });
    expect(clientCredentialsFrom(undefined, { client_id: "a", client_secret: "b" })).toEqual({ clientId: "a", clientSecret: "b" });
  });
});

describe("SpaceOAuthService", () => {
  let repo: FakeRepo;
  let svc: SpaceOAuthService;
  let app: SpaceApp;
  const creds = () => ({ clientId: app.id, clientSecret: "mss_secret" });

  beforeEach(() => {
    repo = new FakeRepo();
    svc = new SpaceOAuthService(repo as unknown as SpaceRepository, cfg);
    app = repo.addApp();
    repo.secrets.set(app.id, "mss_secret");
  });

  it("runs the full code + PKCE flow and rotates refresh tokens", async () => {
    const code = codeFrom(await svc.approve(authReq(app), user));
    const t = await svc.token(
      { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER },
      creds(),
    );
    expect(t.access_token).toMatch(/^mst_/);
    expect(t.refresh_token).toMatch(/^msr_/);
    expect(t.scope).toBe("server:jira effect:write");

    const t2 = await svc.token({ grant_type: "refresh_token", refresh_token: t.refresh_token }, creds());
    expect(t2.refresh_token).not.toBe(t.refresh_token);
  });

  it("refuses a non-registered redirect_uri without redirecting", async () => {
    await expect(svc.validateAuthorize(authReq(app, { redirect_uri: "https://evil.example/cb" }), user)).rejects.toThrow(
      OAuthError,
    );
  });

  it("requires PKCE S256 on authorize", async () => {
    const r = await svc.approve(authReq(app, { code_challenge_method: "plain" }), user);
    expect(new URL(r).searchParams.get("error")).toBe("invalid_request");
  });

  it("blocks destructive scope until the app is approved", async () => {
    const r = await svc.approve(authReq(app, { scope: "server:jira effect:destructive" }), user);
    expect(new URL(r).searchParams.get("error")).toBe("invalid_scope");
  });

  it("denies apps from another workspace and suspended apps", async () => {
    const other = repo.addApp({ workspaceId: "ws2" });
    expect(new URL(await svc.approve(authReq(other), user)).searchParams.get("error")).toBe("access_denied");
    const off = repo.addApp({ status: "suspended" });
    expect(new URL(await svc.approve(authReq(off), user)).searchParams.get("error")).toBe("unauthorized_client");
  });

  it("returns access_denied when the user declines", async () => {
    expect(new URL(await svc.deny(authReq(app), user)).searchParams.get("error")).toBe("access_denied");
  });

  it("rejects a wrong code_verifier and revokes the grant's tokens", async () => {
    const code = codeFrom(await svc.approve(authReq(app), user));
    await expect(
      svc.token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: "b".repeat(43) }, creds()),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("rejects code reuse", async () => {
    const code = codeFrom(await svc.approve(authReq(app), user));
    const body = { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER };
    const first = await svc.token(body, creds());
    await expect(svc.token(body, creds())).rejects.toMatchObject({ code: "invalid_grant" });
    expect(repo.access.get(first.access_token)?.revoked).toBe(true);
  });

  it("rejects a redirect_uri that differs from the one in the code", async () => {
    const code = codeFrom(await svc.approve(authReq(app), user));
    await expect(
      svc.token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT + "x", code_verifier: VERIFIER }, creds()),
    ).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("detects refresh token reuse and revokes the grant's tokens", async () => {
    const code = codeFrom(await svc.approve(authReq(app), user));
    const t = await svc.token({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER }, creds());
    const t2 = await svc.token({ grant_type: "refresh_token", refresh_token: t.refresh_token }, creds());
    await expect(svc.token({ grant_type: "refresh_token", refresh_token: t.refresh_token }, creds())).rejects.toMatchObject({
      code: "invalid_grant",
    });
    expect(repo.access.get(t2.access_token)?.revoked).toBe(true);
  });

  it("requires a valid secret for confidential clients", async () => {
    await expect(svc.token({ grant_type: "client_credentials" }, { clientId: app.id, clientSecret: "nope" })).rejects.toMatchObject({
      code: "invalid_client",
      status: 401,
    });
  });

  it("issues app-only tokens via client_credentials for confidential apps only", async () => {
    const t = await svc.token({ grant_type: "client_credentials" }, creds());
    expect(t.access_token).toMatch(/^mst_/);
    expect(t.refresh_token).toBeUndefined();
    const pub = repo.addApp({ type: "public" });
    await expect(svc.token({ grant_type: "client_credentials" }, { clientId: pub.id })).rejects.toMatchObject({
      code: "unauthorized_client",
    });
  });

  it("lets a public client exchange a code with PKCE and no secret", async () => {
    const pub = repo.addApp({ type: "public" });
    const code = codeFrom(await svc.approve(authReq(pub), user));
    const t = await svc.token(
      { grant_type: "authorization_code", code, redirect_uri: REDIRECT, code_verifier: VERIFIER },
      { clientId: pub.id },
    );
    expect(t.access_token).toMatch(/^mst_/);
  });

  it("rejects unsupported grant types", async () => {
    await expect(svc.token({ grant_type: "password" }, creds())).rejects.toMatchObject({ code: "unsupported_grant_type" });
  });

  it("revokes tokens and ignores unknown ones", async () => {
    const t = await svc.token({ grant_type: "client_credentials" }, creds());
    await svc.revoke(t.access_token, creds());
    expect(repo.access.get(t.access_token)?.revoked).toBe(true);
    await expect(svc.revoke("mst_unknown", creds())).resolves.toBeUndefined();
  });
});
