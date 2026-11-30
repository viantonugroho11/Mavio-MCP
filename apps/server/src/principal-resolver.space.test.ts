import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Request } from "express";
import type { RbacRepository, SpaceRepository } from "@mavio/registry";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";

function req(token: string): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  return { headers, header: (n: string) => headers[n.toLowerCase()] } as unknown as Request;
}

const rbac = { findByApiKey: async () => null } as unknown as RbacRepository;

const space = {
  resolveToken: async (t: string) =>
    t === "mst_good"
      ? {
          principalId: "u1",
          workspaceId: "ws1",
          principalType: "user" as const,
          space: { appId: "app1", grantId: "g1", scopes: ["server:jira"], maxEffect: "read" as const, appActive: true },
        }
      : null,
} as unknown as SpaceRepository;

describe("principal resolver — Space tokens (ADR-030)", () => {
  const saved = process.env.MAVIO_ADMIN_API_KEY;
  beforeEach(() => {
    delete process.env.MAVIO_ADMIN_API_KEY; // dev mode: unknown keys would become root
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.MAVIO_ADMIN_API_KEY;
    else process.env.MAVIO_ADMIN_API_KEY = saved;
  });

  it("resolves a valid token to the user with space context", async () => {
    const p = await resolvePrincipalFromRequest(req("mst_good"), rbac, { space });
    expect(p?.id).toBe("u1");
    expect(p?.scopes).toEqual([]);
    expect((p?.attributes?.space as { appId: string }).appId).toBe("app1");
  });

  it("never falls back to dev root for an invalid space token", async () => {
    expect(await resolvePrincipalFromRequest(req("mst_bad"), rbac, { space })).toBeUndefined();
    expect(await resolvePrincipalFromRequest(req("mst_bad"), rbac)).toBeUndefined();
  });

  it("throws in strict mode for an invalid space token", async () => {
    await expect(resolvePrincipalFromRequest(req("mst_bad"), rbac, { space, strict: true })).rejects.toThrow(
      /invalid space token/,
    );
  });
});
