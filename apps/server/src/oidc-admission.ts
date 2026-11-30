/**
 * ADR-031 admission check for OIDC sign-in. Pure: no I/O, no clock.
 * Runs in the callback before any principal, role or session exists.
 */

export interface AdmissionPolicy {
  /** Lower-case whole domains. Empty = no domain restriction. */
  allowedDomains: string[];
  /** Google: the `hd` claim must be one of `allowedDomains`. */
  requireHostedDomain: boolean;
  requireVerifiedEmail: boolean;
  defaultRole?: string;
}

export interface AdminEntry {
  /** Lower-case email. */
  email: string;
  role: string;
}

export type DenyReason = "missing_subject" | "email_unverified" | "domain_not_allowed";

export type Admission =
  | { ok: true; email?: string; domain?: string; role?: string; roleSource: "admin" | "default" | "none" }
  | { ok: false; reason: DenyReason; email?: string };

/** Policy used when a provider has none: admit everyone, like before ADR-031. */
export const OPEN_POLICY: AdmissionPolicy = {
  allowedDomains: [],
  requireHostedDomain: false,
  requireVerifiedEmail: false,
};

export function admit(
  claims: Record<string, unknown>,
  policy: AdmissionPolicy,
  admins: readonly AdminEntry[] = [],
  fallbackRole?: string,
): Admission {
  const sub = typeof claims.sub === "string" ? claims.sub : "";
  const rawEmail = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
  const email = rawEmail || undefined;
  // Some IdPs send "true" as a string; accept only real booleans or that exact string.
  const verified = claims.email_verified === true || claims.email_verified === "true";

  if (!sub) return { ok: false, reason: "missing_subject", email };
  if (policy.requireVerifiedEmail && (!email || !verified)) {
    return { ok: false, reason: "email_unverified", email };
  }

  const domain = email ? domainOf(email) : undefined;
  const allowed = new Set(policy.allowedDomains.map((d) => d.toLowerCase()));

  if (policy.requireHostedDomain) {
    const hd = typeof claims.hd === "string" ? claims.hd.trim().toLowerCase() : "";
    // The email domain is not trusted here: a personal Google account can use
    // any address. Only the `hd` claim proves Workspace membership.
    if (!hd || !allowed.has(hd)) return { ok: false, reason: "domain_not_allowed", email };
  } else if (allowed.size > 0) {
    if (!domain || !allowed.has(domain)) return { ok: false, reason: "domain_not_allowed", email };
  }

  // Admin emails only match when the IdP verified the address, whatever the policy says.
  if (email && verified) {
    const admin = admins.find((a) => a.email.toLowerCase() === email);
    if (admin) return { ok: true, email, domain, role: admin.role, roleSource: "admin" };
  }
  const role = policy.defaultRole ?? fallbackRole;
  return role
    ? { ok: true, email, domain, role, roleSource: "default" }
    : { ok: true, email, domain, roleSource: "none" };
}

function domainOf(email: string): string | undefined {
  const at = email.lastIndexOf("@");
  if (at <= 0 || at === email.length - 1) return undefined;
  return email.slice(at + 1);
}
