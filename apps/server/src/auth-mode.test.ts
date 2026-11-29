import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import type { RbacRepository } from "@mavio/registry";
import { authMode, listenHost, singleUserPrincipal } from "./auth-mode.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { corsOrigin, csrfProtection } from "./csrf.middleware.js";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

function req(headers: Record<string, string>, method = "GET"): Request {
  return { method, headers, header: (n: string) => headers[n.toLowerCase()] } as unknown as Request;
}

const rbac = { findByApiKey: async (k: string) => (k === "mk_good" ? { id: "svc1", type: "service", workspaceId: "default" } : null) } as unknown as RbacRepository;

describe("auth mode", () => {
  it("defaults to multi and binds loopback only in single", () => {
    expect(authMode({})).toBe("multi");
    expect(authMode({ MAVIO_AUTH_MODE: "single" })).toBe("single");
    expect(listenHost({})).toBeUndefined();
    expect(listenHost({ MAVIO_AUTH_MODE: "single" })).toBe("127.0.0.1");
    expect(listenHost({ MAVIO_AUTH_MODE: "single", MAVIO_HTTP_HOST: "0.0.0.0" })).toBe("0.0.0.0");
  });
});

describe("resolver in single-user mode", () => {
  beforeEach(() => {
    process.env.MAVIO_AUTH_MODE = "single";
    process.env.MAVIO_ADMIN_API_KEY = "admin-key";
  });

  it("treats a request with no credential as the owner", async () => {
    expect(await resolvePrincipalFromRequest(req({}), rbac, { strict: true })).toEqual(singleUserPrincipal());
  });

  it("still validates credentials that are sent", async () => {
    expect((await resolvePrincipalFromRequest(req({ authorization: "Bearer mk_good" }), rbac))?.id).toBe("svc1");
    await expect(resolvePrincipalFromRequest(req({ authorization: "Bearer mk_bad" }), rbac, { strict: true })).rejects.toThrow();
    await expect(resolvePrincipalFromRequest(req({ authorization: "Bearer mst_bad" }), rbac, { strict: true })).rejects.toThrow(
      /invalid space token/,
    );
  });

  it("does not apply in multi mode", async () => {
    process.env.MAVIO_AUTH_MODE = "multi";
    await expect(resolvePrincipalFromRequest(req({}), rbac, { strict: true })).rejects.toThrow();
  });
});

function runCsrf(headers: Record<string, string>): { status?: number; next: boolean } {
  const out: { status?: number; next: boolean } = { next: false };
  const res = {
    status(c: number) {
      out.status = c;
      return this;
    },
    json() {
      return this;
    },
  } as unknown as Response;
  csrfProtection()(req(headers, "POST"), res, () => {
    out.next = true;
  });
  return out;
}

describe("CSRF and CORS in single-user mode", () => {
  beforeEach(() => {
    process.env.MAVIO_AUTH_MODE = "single";
    process.env.MAVIO_TRUSTED_ORIGINS = "";
    process.env.MAVIO_WEB_URL = "http://localhost:3010";
  });

  it("blocks cross-site unsafe requests that would act as the owner", () => {
    expect(runCsrf({ origin: "https://evil.example" })).toMatchObject({ next: false, status: 403 });
  });

  it("allows the console origin, credentialed calls and non-browser clients", () => {
    expect(runCsrf({ origin: "http://localhost:3010" }).next).toBe(true);
    expect(runCsrf({ origin: "https://evil.example", authorization: "Bearer mk_x" }).next).toBe(true);
    expect(runCsrf({}).next).toBe(true);
  });

  it("only lets trusted origins read responses", () => {
    const policy = corsOrigin();
    expect(typeof policy).toBe("function");
    const check = (o?: string) => {
      const cb = vi.fn();
      (policy as (o: string | undefined, cb: (e: Error | null, ok?: boolean) => void) => void)(o, cb);
      return cb.mock.calls[0]?.[1];
    };
    expect(check("http://localhost:3010")).toBe(true);
    expect(check("https://evil.example")).toBe(false);
    expect(check(undefined)).toBe(true);
  });

  it("keeps reflecting any origin in multi mode", () => {
    process.env.MAVIO_AUTH_MODE = "multi";
    expect(corsOrigin()).toBe(true);
  });
});
