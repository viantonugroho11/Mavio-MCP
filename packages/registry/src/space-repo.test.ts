import { describe, expect, it } from "vitest";
import { SpaceScopeError, canViewApp, hashSpaceSecret, validateRequestedScopes, type SpaceVisibility } from "./space-repo.js";

describe("canViewApp", () => {
  const owner = { id: "u-owner", workspaceId: "ws-1" };
  const sameWs = { id: "u-peer", workspaceId: "ws-1", email: "Peer@Example.com" };
  const otherWs = { id: "u-other", workspaceId: "ws-2", email: "other@example.com" };
  const app = (visibility: SpaceVisibility) => ({ visibility, ownerPrincipalId: "u-owner", workspaceId: "ws-1" });

  it("always lets the owner view, regardless of visibility", () => {
    for (const v of ["private", "org", "users"] as const) {
      expect(canViewApp(app(v), owner, [])).toBe(true);
    }
  });

  it("never lets another workspace view", () => {
    for (const v of ["private", "org", "users"] as const) {
      expect(canViewApp(app(v), otherWs, ["other@example.com"])).toBe(false);
    }
  });

  it("private hides the app from non-owners in the workspace", () => {
    expect(canViewApp(app("private"), sameWs, ["peer@example.com"])).toBe(false);
  });

  it("org lets any same-workspace viewer see the app", () => {
    expect(canViewApp(app("org"), sameWs, [])).toBe(true);
  });

  it("users requires the viewer email on the share list, case-insensitively", () => {
    expect(canViewApp(app("users"), sameWs, ["peer@example.com"])).toBe(true);
    expect(canViewApp(app("users"), sameWs, ["  PEER@example.com "])).toBe(true);
    expect(canViewApp(app("users"), sameWs, ["someone@example.com"])).toBe(false);
  });

  it("users denies a viewer with no email", () => {
    expect(canViewApp(app("users"), { id: "u-svc", workspaceId: "ws-1" }, ["peer@example.com"])).toBe(false);
  });
});

describe("space scope validation", () => {
  const allowed = ["server:jira", "tool:github.create_pr", "effect:write", "effect:destructive"];

  it("accepts allowed scopes and dedupes", () => {
    expect(validateRequestedScopes(["server:jira", "server:jira", "effect:write"], allowed, true)).toEqual([
      "server:jira",
      "effect:write",
    ]);
  });

  it("rejects scopes outside the app allow-list", () => {
    expect(() => validateRequestedScopes(["server:slack"], allowed, false)).toThrow(SpaceScopeError);
  });

  it("rejects malformed scopes", () => {
    expect(() => validateRequestedScopes(["admin"], [...allowed, "admin"], false)).toThrow(/invalid scope/);
  });

  it("blocks destructive until the app is approved", () => {
    expect(() => validateRequestedScopes(["effect:destructive"], allowed, true)).toThrow(/approval/);
    expect(validateRequestedScopes(["effect:destructive"], allowed, false)).toEqual(["effect:destructive"]);
  });

  it("hashes secrets deterministically", () => {
    expect(hashSpaceSecret("mss_x")).toBe(hashSpaceSecret("mss_x"));
    expect(hashSpaceSecret("mss_x")).toMatch(/^[0-9a-f]{64}$/);
  });
});
