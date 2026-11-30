import { describe, expect, it } from "vitest";
import {
  isValidSpaceScope,
  maxEffectFromScopes,
  spaceContextOf,
  spaceEffectAllows,
  spaceScopeAllows,
  type SpaceContext,
} from "./space.js";

const ctx = (over: Partial<SpaceContext> = {}): SpaceContext => ({
  appId: "app1",
  grantId: "g1",
  scopes: ["server:jira", "tool:github.create_pr"],
  maxEffect: "write",
  appActive: true,
  ...over,
});

describe("space scopes", () => {
  it("validates scope syntax", () => {
    for (const ok of ["tools:read", "server:jira", "tool:github.create_pr", "effect:destructive"]) {
      expect(isValidSpaceScope(ok)).toBe(true);
    }
    for (const bad of ["", "server:", "tool:nodot", "effect:all", "admin", "server:a b"]) {
      expect(isValidSpaceScope(bad)).toBe(false);
    }
  });

  it("picks the highest effect scope, with fallback", () => {
    expect(maxEffectFromScopes(["effect:read", "effect:write"])).toBe("write");
    expect(maxEffectFromScopes(["server:x"])).toBe("read");
    expect(maxEffectFromScopes(["server:x"], "write")).toBe("write");
  });

  it("allows server-wide and single-tool scopes", () => {
    expect(spaceScopeAllows(ctx(), "jira", "search").allowed).toBe(true);
    expect(spaceScopeAllows(ctx(), "github", "create_pr").allowed).toBe(true);
  });

  it("denies tools outside the grant", () => {
    expect(spaceScopeAllows(ctx(), "github", "delete_repo").allowed).toBe(false);
    expect(spaceScopeAllows(ctx(), "slack", "post").allowed).toBe(false);
  });

  it("denies everything for an inactive app", () => {
    const d = spaceScopeAllows(ctx({ appActive: false }), "jira", "search");
    expect(d.allowed).toBe(false);
    expect(d.reason).toMatch(/not active/);
  });

  it("enforces the effect ceiling", () => {
    expect(spaceEffectAllows(ctx(), "read").allowed).toBe(true);
    expect(spaceEffectAllows(ctx(), "write").allowed).toBe(true);
    expect(spaceEffectAllows(ctx(), "destructive").allowed).toBe(false);
    expect(spaceEffectAllows(ctx({ maxEffect: "destructive" }), "destructive").allowed).toBe(true);
  });

  it("reads space context from principal attributes", () => {
    expect(spaceContextOf(undefined)).toBeUndefined();
    expect(spaceContextOf({ other: 1 })).toBeUndefined();
    expect(spaceContextOf({ space: ctx() })?.appId).toBe("app1");
  });
});
