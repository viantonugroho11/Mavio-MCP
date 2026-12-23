# ADR-031: Domain-restricted OIDC sign-in (Google Workspace and others)

**Status:** Accepted (partially implemented; see Implementation status)
**Date:** 2026-11-29 (revised 2026-11-30)
**Deciders:** Platform Architecture, Security
**Depends on:** ADR-007, ADR-015 · **Relates:** ADR-009, ADR-016, ADR-030

## Context
Mavio already signs people in with any OIDC provider
(`apps/server/src/login.controller.ts`). Google works today: register a
provider with issuer `https://accounts.google.com`, a client ID and a secret
reference. The callback, however, trusts **every** account the IdP returns:

1. **No domain restriction.** Any Google account, including personal gmail.com
   accounts, completes sign-in. A team that wants "only `@acme.com`" cannot
   express it.
2. **Principal and role are granted before any check.** `ensurePrincipal` runs
   first, and on first sign-in `MAVIO_OIDC_DEFAULT_ROLE` is assigned in workspace
   `default`. With a default role set, anyone on the internet with a Google
   account gets that role.
3. **No safe way to name admins.** Admin rights are granted by hand after a
   first sign-in, or by setting a powerful default role for everyone.
4. **Failures are raw JSON.** A rejected or broken callback shows
   `{"error": ...}` instead of returning to the sign-in page with a message.

Google signals Workspace membership with the `hd` (hosted domain) claim in the
ID token. It is present only for Workspace accounts, so checking it rejects
personal accounts. The `hd` *request* parameter only filters Google's account
chooser and can be removed by the user, so it is a convenience, never a control.

## Decision
Add an **admission policy** to each OIDC provider, declared in `mavio.yaml`
(ADR-007), and evaluate it in the callback **before** any principal, role or
session is created. Every admitted user lands in workspace `default` with the
policy's default role. **Admin roles come only from an email allow-list in
YAML.** Every failure returns to the sign-in page with a plain message.

### Configuration (YAML is the source of truth)
```yaml
auth:
  oidc:
    providers:
      - id: google
        issuer: https://accounts.google.com
        clientId: ${GOOGLE_CLIENT_ID}
        clientSecretRef: env:GOOGLE_CLIENT_SECRET
        policy:
          allowedDomains: [acme.com]      # empty = no domain restriction
          requireHostedDomain: true       # Google: `hd` claim must be in allowedDomains
          requireVerifiedEmail: true      # default true
          defaultRole: viewer             # role for every admitted user; omit = no role
          hdHint: acme.com                # sent as hd= (account-chooser filter only)
    admins:                               # YAML only; never settable from DB or API
      - email: alice@acme.com
        role: owner
      - email: bob@acme.com
        role: admin
```

- **Workspace is always `default`.** There is no domain → workspace mapping.
  Multi-workspace routing (ADR-011) is out of scope and can be added later.
- **`admins`** maps exact, lower-cased email addresses to a role. An email
  listed here must still pass the provider's admission policy; the list grants a
  role, it never bypasses the domain check.
- **DB override.** An admin may change `allowedDomains`, `requireHostedDomain`,
  `requireVerifiedEmail`, `defaultRole` and `hdHint` at runtime through
  `PUT /api/auth/providers/:id/policy`. Rules:
  - Override is stored in `oidc_provider_policy_overrides` and wins over YAML
    for the fields it sets; unset fields fall back to YAML.
  - It is disabled unless `auth.oidc.allowPolicyOverride: true` in YAML.
  - It can never grant an admin role: `defaultRole` from an override is checked
    against a YAML ceiling, `auth.oidc.maxDefaultRole` (default `viewer`), using
    the RBAC role order.
  - The `admins` list has no override. Changing admins needs a config change.
  - Every override write is audited (ADR-016), and `GET .../policy` shows the
    effective policy plus which fields come from YAML and which from DB.
- **`MAVIO_OIDC_DEFAULT_ROLE`** stays as a fallback when a provider sets no
  `defaultRole`, and is marked deprecated.

### Admission check (pure function, unit-tested)
`admit(claims, policy, admins) → { ok: true, role } | { ok: false, reason }`

1. `sub` present, else `missing_subject`.
2. If `requireVerifiedEmail`: `email_verified === true` and `email` present,
   else `email_unverified`.
3. Domain = the part of `email` after the last `@`, lower-cased.
4. If `requireHostedDomain`: `hd` claim present and in `allowedDomains`, else
   `domain_not_allowed`. The email domain alone is not trusted for this check.
5. Else if `allowedDomains` is non-empty: email domain in `allowedDomains`,
   else `domain_not_allowed`.
6. Role: the `admins` entry whose `email` equals the lower-cased email; else
   `defaultRole ?? MAVIO_OIDC_DEFAULT_ROLE`; else no role.

Matching is exact on whole domains and whole emails. `acme.com` does not admit
`evil-acme.com` or `acme.com.evil.io`. Subdomains are admitted only if listed
explicitly. Admin emails are matched only when `email_verified` is true, even
if a provider sets `requireVerifiedEmail: false`.

### Callback order (changed)
`state check → token exchange → admit() → ensurePrincipal → role sync →
session → redirect`. A rejected admission creates nothing and writes an
`auth.oidc.login` audit event with `outcome: "denied"` and the reason. The
email is recorded; tokens are not.

Re-check on every sign-in, not only the first. Role sync on every sign-in:
- An email added to `admins` gets that role on its next sign-in.
- An email removed from `admins` drops back to `defaultRole` on its next
  sign-in. Only roles that came from this policy are removed; roles an admin
  granted by hand stay. Each assignment records its source (`oidc-policy` or
  `manual`) so the two can be told apart.
- A user no longer admitted (domain removed, left the Workspace) is refused.
- Existing sessions are not revoked by this ADR; they expire normally.

### Errors back to the sign-in page
Callback failures redirect to `/login?error=<code>` on the web console
(`MAVIO_WEB_URL`). The page maps codes to plain copy, for example
`domain_not_allowed` → "This Google account isn’t part of an allowed
organization. Sign in with your work account." Unknown codes get a generic
message. The raw IdP error is logged, never shown.

### Console
A read-mostly **Sign-in methods** page (`server:admin`): lists providers, shows
the effective policy with a "from YAML" / "overridden" marker per field, the
redirect URI to paste into Google Cloud Console, and the admin list (read-only,
emails only). The edit form appears only when `allowPolicyOverride` is on.
Adding or removing a provider, client secrets and admins are YAML-only.

### Out of scope
- Domain → workspace mapping and multi-workspace sign-in (ADR-011).
- Google Workspace group membership (needs the Admin SDK and a service account).
- SCIM provisioning and de-provisioning.
- Revoking live sessions when the policy changes.

## Options Considered

### Option A: YAML policy, admin allow-list in YAML, narrow DB override (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Low–Med: config schema, one pure function, one override table, callback reorder |
| Cost | No new dependencies |
| Security | Admin rights reviewable in git; runtime changes capped below admin |
| Team familiarity | High: follows ADR-007 and the existing controller |
| Reversibility | High: empty policy = current behavior |

### Option B: Policy fully in DB, edited in the console
**Pros:** no redeploy to change anything. **Cons:** whoever holds a console
admin session can widen sign-in or make themselves owner; nothing in git shows
who the admins are; conflicts with ADR-007.

### Option C: Env vars only (`MAVIO_OIDC_ALLOWED_DOMAINS`, `MAVIO_OIDC_ADMINS`)
**Pros:** simplest. **Cons:** one policy for all providers, lists in env vars
are awkward to review, no runtime adjustment.

### Option D: Rely on Google Cloud "Internal" OAuth consent screen
Limits the OAuth app to one Workspace org on Google’s side. **Pros:** zero
code. **Cons:** Google-only, invisible to Mavio, and a later switch to
*External* silently opens sign-in. Recommended **in addition** to Option A.

## Trade-off Analysis
A keeps the dangerous part (who is admin) in reviewed config and lets the safe
part (who may sign in, at what low role) change at runtime. B is convenient but
lets a compromised admin session escalate. C cannot express per-provider rules.
D is good belt-and-braces but cannot be the control. A wins; D goes in the
setup docs.

## Consequences
- **Easier:** "only @acme.com" is one YAML line; admins are listed in git;
  failed sign-ins are audited and explained.
- **Harder:** changing admins needs a config change and restart (or config
  reload). Misconfigured `allowedDomains` can lock everyone out; keep the admin
  API key as break-glass and document it.
- **Behavior change:** callback failures redirect instead of returning JSON;
  roles from the policy are synced on every sign-in.
- **Revisit:** domain → workspace mapping when multi-tenant sign-in is needed;
  group-based admission when Workspace groups are needed.

## Implementation status (2026-12-23)
Sign-in policy, admin list and role sync shipped. Open: policy override API and console page, setup docs, and a test against a stub issuer.

## Action Items
1. [x] Config schema: `auth.oidc.providers[].policy`, `auth.oidc.admins`, `allowPolicyOverride`, `maxDefaultRole`; validation (domains and emails lower-cased, no wildcards, roles exist). Load YAML providers into the provider registry at startup.
2. [x] `admit()` pure function + unit tests: personal gmail rejected under `requireHostedDomain`, look-alike domains rejected, unverified email rejected, admin match needs verified email, admin still needs domain pass, empty policy = allow.
3. [x] Callback reorder: `admit()` before `ensurePrincipal`; role sync with assignment source (`oidc-policy` / `manual`); re-check every sign-in; denied audit event.
4. [ ] Policy override: `oidc_provider_policy_overrides` table, `GET/PUT /api/auth/providers/:id/policy`, `maxDefaultRole` ceiling, audit on write, off by default.
5. [x] Send `hd` hint on the authorization request when `hdHint` is set.
6. [x] Redirect callback failures to `/login?error=<code>`; login page renders the message.
7. [ ] Console "Sign-in methods" page: effective policy with source markers, redirect-URI copy, read-only admin list, edit form behind `allowPolicyOverride`.
8. [ ] Docs: Google Cloud setup (Internal consent screen + YAML policy), break-glass access, `MAVIO_OIDC_DEFAULT_ROLE` deprecation note.
9. [ ] Integration test against a stub OIDC issuer: admit, deny, admin promote and demote, override ceiling, redirect.
