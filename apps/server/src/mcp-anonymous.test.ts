import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Request } from "express";
import type { RbacRepository } from "@mavio/registry";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { RouterService } from "./router.service.js";

const saved = { ...process.env };
beforeEach(() => {
  delete process.env.MAVIO_AUTH_MODE;
  delete process.env.MAVIO_ADMIN_API_KEY;
  delete process.env.MAVIO_DEV_OPEN;
});
afterEach(() => {
  process.env = { ...saved };
});

const rbac = { findByApiKey: async () => null } as unknown as RbacRepository;
const req = (headers: Record<string, string> = {}): Request =>
  ({ headers, header: (n: string) => headers[n.toLowerCase()] }) as unknown as Request;

describe("requests without a valid credential", () => {
  it("are rejected in multi mode when no admin key is configured", async () => {
    await expect(resolvePrincipalFromRequest(req(), rbac, { strict: true })).rejects.toThrow();
    await expect(
      resolvePrincipalFromRequest(req({ authorization: "Bearer nope" }), rbac, { strict: true }),
    ).rejects.toThrow();
  });

  it("become the dev principal only with MAVIO_DEV_OPEN=1 and no credential", async () => {
    process.env.MAVIO_DEV_OPEN = "1";
    expect((await resolvePrincipalFromRequest(req(), rbac, { strict: true }))?.id).toBe("dev");
    await expect(
      resolvePrincipalFromRequest(req({ authorization: "Bearer nope" }), rbac, { strict: true }),
    ).rejects.toThrow();
  });

  it("ignore MAVIO_DEV_OPEN when an admin key is configured", async () => {
    process.env.MAVIO_DEV_OPEN = "1";
    process.env.MAVIO_ADMIN_API_KEY = "admin-key";
    await expect(resolvePrincipalFromRequest(req(), rbac, { strict: true })).rejects.toThrow();
  });

  it("cannot invoke a tool even if they reach the router", async () => {
    const router = Object.create(RouterService.prototype) as {
      authorizeTool(p: undefined, d: unknown, t: string): Promise<{ allowed: boolean }>;
    };
    expect((await router.authorizeTool(undefined, { id: "s" }, "t")).allowed).toBe(false);
  });
});
