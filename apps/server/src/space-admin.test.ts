import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request } from "express";
import type { Principal } from "@mavio/core";
import type { SpaceApp, SpaceGrant } from "@mavio/registry";
import { SpaceScopeError } from "@mavio/registry";
import { SpaceAdminController, parseCreateApp, requireAppApproval } from "./space-admin.controller.js";
import { consentRedirectUrl, webConsoleUrl } from "./space-oauth.controller.js";
import { ApiKeyGuard } from "./auth.guard.js";

describe("parseCreateApp", () => {
  const ok = { name: " Demo ", type: "confidential", redirectUris: ["https://a.example/cb"], allowedScopes: ["tools:read"] };

  it("normalizes a valid body", () => {
    expect(parseCreateApp(ok)).toEqual({ name: "Demo", type: "confidential", redirectUris: ["https://a.example/cb"], allowedScopes: ["tools:read"] });
  });

  it("allows http only for localhost", () => {
    expect(() => parseCreateApp({ ...ok, redirectUris: ["http://localhost:5173/cb"] })).not.toThrow();
    expect(() => parseCreateApp({ ...ok, redirectUris: ["http://a.example/cb"] })).toThrow(/https/);
  });

  it("rejects bad input", () => {
    for (const bad of [
      { ...ok, name: "" },
      { ...ok, type: "other" },
      { ...ok, redirectUris: "https://a.example" },
      { ...ok, redirectUris: ["not a url"] },
      { ...ok, redirectUris: ["https://a.example/cb#frag"] },
      { ...ok, allowedScopes: [] },
    ]) {
      expect(() => parseCreateApp(bad)).toThrow();
    }
  });

  it("requires app approval unless explicitly disabled", () => {
    expect(requireAppApproval({})).toBe(true);
    expect(requireAppApproval({ MAVIO_SPACE_REQUIRE_APP_APPROVAL: "false" })).toBe(false);
  });
});

describe("consent redirect", () => {
  it("forwards the query to the web consent page", () => {
    expect(webConsoleUrl({ MAVIO_WEB_URL: "https://console.example.com/" })).toBe("https://console.example.com");
    expect(consentRedirectUrl("/space/oauth/authorize?client_id=a&state=s", {})).toBe(
      "http://localhost:3000/space/consent?client_id=a&state=s",
    );
  });
});

describe("ApiKeyGuard and Space tokens", () => {
  const saved = process.env.MAVIO_ADMIN_API_KEY;
  afterEach(() => {
    if (saved === undefined) delete process.env.MAVIO_ADMIN_API_KEY;
    else process.env.MAVIO_ADMIN_API_KEY = saved;
  });

  it("rejects mst_ tokens on the /api surface, even in dev mode", async () => {
    delete process.env.MAVIO_ADMIN_API_KEY; // dev mode would turn unknown keys into root
    const headers: Record<string, string> = { authorization: "Bearer mst_validlooking" };
    const req = { headers, header: (n: string) => headers[n.toLowerCase()] };
    const guard = new ApiKeyGuard({ findByApiKey: async () => null } as never, { read: async () => null } as never);
    const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as never;
    await expect(guard.canActivate(ctx)).rejects.toThrow(/invalid space token/);
  });
});

function app(over: Partial<SpaceApp> = {}): SpaceApp {
  return {
    id: "app1",
    workspaceId: "ws1",
    name: "Demo",
    ownerPrincipalId: "owner",
    servicePrincipalId: "svc",
    type: "confidential",
    redirectUris: [],
    allowedScopes: ["tools:read"],
    status: "suspended",
    requiresApproval: true, visibility: "private", delegated: false,
    createdAt: new Date(),
    ...over,
  };
}

const grant = (over: Partial<SpaceGrant> = {}): SpaceGrant => ({
  id: "g1",
  appId: "app1",
  principalId: "user1",
  scopes: ["tools:read"],
  grantedAt: new Date(),
  revokedAt: null,
  ...over,
});

const reqAs = (p: Principal) => ({ principal: p }) as unknown as Request;
const user = (id: string, workspaceId = "ws1"): Principal => ({ id, type: "user", workspaceId, scopes: [] });

type RepoKey =
  | "listApps" | "createApp" | "issueSecret" | "getApp" | "listSecrets" | "listGrantsForApp" | "revokeSecret"
  | "getGrant" | "revokeGrant" | "setStatus" | "setRequiresApproval" | "listGrantsForPrincipal";

describe("SpaceAdminController", () => {
  let repo: Record<RepoKey, ReturnType<typeof vi.fn>>;
  let approvers: Set<string>;
  let ctl: SpaceAdminController;

  beforeEach(() => {
    approvers = new Set(["admin"]);
    repo = {
      listApps: vi.fn(async () => [app(), app({ id: "app2", ownerPrincipalId: "other" })]),
      createApp: vi.fn(async (i: { name: string; type: "confidential" | "public"; requireApproval: boolean }) =>
        app({ name: i.name, type: i.type, status: i.requireApproval ? "suspended" : "active" }),
      ),
      issueSecret: vi.fn(async () => "mss_secret"),
      getApp: vi.fn(async (id: string) => {
        if (id === "app1") return app();
        if (id === "foreign") return app({ id: "foreign", workspaceId: "ws2", ownerPrincipalId: "owner" });
        throw new Error("not found");
      }),
      listSecrets: vi.fn(async () => []),
      listGrantsForApp: vi.fn(async () => [grant()]),
      revokeSecret: vi.fn(async () => undefined),
      getGrant: vi.fn(async (id: string) => (id === "g1" ? grant() : id === "g-other-app" ? grant({ appId: "app9" }) : null)),
      revokeGrant: vi.fn(async () => undefined),
      setStatus: vi.fn(async () => undefined),
      setRequiresApproval: vi.fn(async () => undefined),
      listGrantsForPrincipal: vi.fn(async () => [grant()]),
    };
    const policy = { can: async (p: Principal) => ({ allowed: approvers.has(p.id), reason: "" }) };
    ctl = new SpaceAdminController(repo as never, policy as never, { log: () => undefined } as never);
  });

  it("shows owners only their own apps, approvers every app", async () => {
    expect((await ctl.listApps(reqAs(user("owner")))).apps.map((a) => a.id)).toEqual(["app1"]);
    const all = await ctl.listApps(reqAs(user("admin")));
    expect(all.apps).toHaveLength(2);
    expect(all.canApprove).toBe(true);
  });

  it("creates an app owned by the caller and returns the secret once", async () => {
    const r = await ctl.createApp({ name: "X", type: "confidential", allowedScopes: ["tools:read"] }, reqAs(user("dev1")));
    expect(repo.createApp.mock.calls[0]?.[0]).toMatchObject({ ownerPrincipalId: "dev1", workspaceId: "ws1", requireApproval: true });
    expect(r.clientSecret).toBe("mss_secret");
  });

  it("does not issue a secret for public apps", async () => {
    const r = await ctl.createApp({ name: "X", type: "public", allowedScopes: ["tools:read"] }, reqAs(user("dev1")));
    expect(r.clientSecret).toBeUndefined();
    expect(repo.issueSecret).not.toHaveBeenCalled();
  });

  it("turns repository scope errors into 400", async () => {
    repo.createApp.mockRejectedValueOnce(new SpaceScopeError("invalid scope: admin"));
    await expect(ctl.createApp({ name: "X", type: "public", allowedScopes: ["admin"] }, reqAs(user("dev1")))).rejects.toMatchObject({
      status: 400,
    });
  });

  it("lets only the owner or an approver manage an app", async () => {
    await expect(ctl.getApp("app1", reqAs(user("owner")))).resolves.toMatchObject({ app: { id: "app1" } });
    await expect(ctl.getApp("app1", reqAs(user("admin")))).resolves.toBeTruthy();
    await expect(ctl.issueSecret("app1", reqAs(user("stranger")))).rejects.toMatchObject({ status: 403 });
  });

  it("hides apps from other workspaces behind 404", async () => {
    await expect(ctl.getApp("foreign", reqAs(user("owner")))).rejects.toMatchObject({ status: 404 });
    await expect(ctl.setStatus("foreign", { status: "active" }, reqAs(user("admin")))).rejects.toMatchObject({ status: 404 });
    await expect(ctl.getApp("missing", reqAs(user("owner")))).rejects.toMatchObject({ status: 404 });
  });

  it("validates status and destructive bodies", async () => {
    await expect(ctl.setStatus("app1", { status: "deleted" }, reqAs(user("admin")))).rejects.toMatchObject({ status: 400 });
    await expect(ctl.setDestructive("app1", { allowed: "yes" }, reqAs(user("admin")))).rejects.toMatchObject({ status: 400 });
    await ctl.setDestructive("app1", { allowed: true }, reqAs(user("admin")));
    expect(repo.setRequiresApproval).toHaveBeenCalledWith("app1", false);
  });

  it("revokes an app grant only if it belongs to that app", async () => {
    await ctl.revokeAppGrant("app1", "g1", reqAs(user("owner")));
    expect(repo.revokeGrant).toHaveBeenCalledWith("g1");
    await expect(ctl.revokeAppGrant("app1", "g-other-app", reqAs(user("owner")))).rejects.toMatchObject({ status: 404 });
  });

  it("lets users see and revoke only their own grants", async () => {
    const mine = await ctl.myGrants(reqAs(user("user1")));
    expect(mine.grants[0]?.app?.name).toBe("Demo");
    await ctl.revokeMyGrant("g1", reqAs(user("user1")));
    expect(repo.revokeGrant).toHaveBeenCalledWith("g1");
    await expect(ctl.revokeMyGrant("g1", reqAs(user("someone-else")))).rejects.toMatchObject({ status: 404 });
  });
});
