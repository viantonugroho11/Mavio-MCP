import { describe, expect, it } from "vitest";
import { admit, OPEN_POLICY, type AdmissionPolicy } from "./oidc-admission.js";

const workspace: AdmissionPolicy = {
  allowedDomains: ["acme.com"],
  requireHostedDomain: true,
  requireVerifiedEmail: true,
  defaultRole: "viewer",
};
const byEmail: AdmissionPolicy = { ...workspace, requireHostedDomain: false };
const admins = [{ email: "alice@acme.com", role: "owner" }];

const claims = (over: Record<string, unknown> = {}) => ({
  sub: "123",
  email: "bob@acme.com",
  email_verified: true,
  hd: "acme.com",
  ...over,
});

describe("admit", () => {
  it("empty policy admits everyone without a role", () => {
    expect(admit({ sub: "x" }, OPEN_POLICY)).toEqual({ ok: true, roleSource: "none" });
  });

  it("empty policy uses the env fallback role", () => {
    const r = admit({ sub: "x" }, OPEN_POLICY, [], "viewer");
    expect(r).toMatchObject({ ok: true, role: "viewer", roleSource: "default" });
  });

  it("requires sub", () => {
    expect(admit(claims({ sub: undefined }), workspace)).toMatchObject({ ok: false, reason: "missing_subject" });
  });

  it("rejects unverified email", () => {
    expect(admit(claims({ email_verified: false }), workspace)).toMatchObject({ ok: false, reason: "email_unverified" });
    expect(admit(claims({ email: undefined }), workspace)).toMatchObject({ ok: false, reason: "email_unverified" });
  });

  it("admits a Workspace account with the default role", () => {
    expect(admit(claims(), workspace)).toMatchObject({ ok: true, role: "viewer", roleSource: "default" });
  });

  it("rejects personal gmail under requireHostedDomain", () => {
    const r = admit(claims({ email: "bob@gmail.com", hd: undefined }), workspace);
    expect(r).toMatchObject({ ok: false, reason: "domain_not_allowed" });
  });

  it("does not trust the email domain when hd is required", () => {
    // Personal Google account registered with a company address: no hd claim.
    const r = admit(claims({ hd: undefined }), workspace);
    expect(r).toMatchObject({ ok: false, reason: "domain_not_allowed" });
  });

  it("rejects a Workspace account from another org", () => {
    const r = admit(claims({ email: "eve@other.io", hd: "other.io" }), workspace);
    expect(r).toMatchObject({ ok: false, reason: "domain_not_allowed" });
  });

  it("rejects look-alike domains", () => {
    for (const email of ["x@evil-acme.com", "x@acme.com.evil.io", "x@sub.acme.com"]) {
      expect(admit(claims({ email }), byEmail)).toMatchObject({ ok: false, reason: "domain_not_allowed" });
    }
  });

  it("matches domains case-insensitively", () => {
    expect(admit(claims({ email: "Bob@ACME.com" }), byEmail)).toMatchObject({ ok: true, email: "bob@acme.com" });
  });

  it("gives listed admins their role", () => {
    const r = admit(claims({ email: "Alice@acme.com" }), workspace, admins);
    expect(r).toMatchObject({ ok: true, role: "owner", roleSource: "admin" });
  });

  it("admin still needs to pass the domain check", () => {
    const r = admit(claims({ email: "alice@acme.com", hd: undefined }), workspace, admins);
    expect(r).toMatchObject({ ok: false, reason: "domain_not_allowed" });
  });

  it("admin match needs a verified email even when the policy does not", () => {
    const loose: AdmissionPolicy = { ...byEmail, requireVerifiedEmail: false };
    const r = admit(claims({ email: "alice@acme.com", email_verified: false }), loose, admins);
    expect(r).toMatchObject({ ok: true, role: "viewer", roleSource: "default" });
  });

  it("no default role and not admin means no role", () => {
    const r = admit(claims(), { ...workspace, defaultRole: undefined });
    expect(r).toMatchObject({ ok: true, roleSource: "none" });
  });
});
