import { describe, expect, it } from "vitest";
import { MavioConfigSchema } from "@mavio/config";

const base = { version: 1, mavio: {}, database: { url: "postgres://x" }, cache: { url: "redis://x" } };
const provider = {
  id: "google",
  issuer: "https://accounts.google.com",
  clientId: "cid",
  clientSecretRef: "env:GOOGLE_CLIENT_SECRET",
  redirectUri: "https://mavio.acme.com/auth/google/callback",
};
const parse = (oidc: unknown) => MavioConfigSchema.safeParse({ ...base, auth: { oidc } });

describe("auth.oidc config", () => {
  it("defaults to no providers, no admins, override off", () => {
    const r = MavioConfigSchema.parse({ ...base, auth: {} });
    expect(r.auth.oidc).toEqual({ providers: [], admins: [], allowPolicyOverride: false, maxDefaultRole: "viewer" });
  });

  it("applies policy defaults and lower-cases domains and emails", () => {
    const r = parse({
      providers: [{ ...provider, policy: { allowedDomains: ["ACME.com"], defaultRole: "viewer" } }],
      admins: [{ email: "Alice@ACME.com", role: "owner" }],
    });
    expect(r.success).toBe(true);
    if (!r.success) return;
    expect(r.data.auth.oidc.providers[0]!.policy).toEqual({
      allowedDomains: ["acme.com"],
      requireHostedDomain: false,
      requireVerifiedEmail: true,
      defaultRole: "viewer",
    });
    expect(r.data.auth.oidc.admins[0]!.email).toBe("alice@acme.com");
  });

  it.each(["*.acme.com", "@acme.com", "acme", "acme .com"])("rejects domain %s", (d) => {
    expect(parse({ providers: [{ ...provider, policy: { allowedDomains: [d] } }] }).success).toBe(false);
  });

  it("requireHostedDomain needs allowedDomains", () => {
    expect(parse({ providers: [{ ...provider, policy: { requireHostedDomain: true } }] }).success).toBe(false);
  });

  it("rejects duplicate provider ids and admin emails", () => {
    expect(parse({ providers: [provider, provider] }).success).toBe(false);
    expect(
      parse({ admins: [{ email: "a@acme.com", role: "owner" }, { email: "A@acme.com", role: "admin" }] }).success,
    ).toBe(false);
  });
});
