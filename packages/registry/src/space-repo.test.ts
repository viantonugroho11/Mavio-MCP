import { describe, expect, it } from "vitest";
import { SpaceScopeError, hashSpaceSecret, validateRequestedScopes } from "./space-repo.js";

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
