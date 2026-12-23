# ADR-030: Mavio Space — registered apps call MCP tools on behalf of users

**Status:** Accepted (implemented)
**Date:** 2026-11-29
**Deciders:** Platform Architecture, Security, DevEx
**Depends on:** ADR-015, ADR-017 · **Relates:** ADR-009, ADR-016, ADR-018, ADR-020, ADR-021, ADR-029

## Context
Every Mavio client today is an MCP client: an AI agent (Claude Code, Cursor,
custom agent) that speaks JSON-RPC to `POST /mcp` with one credential
([ADR-017](ADR-017-client-connection-model.md)). That leaves out a large class
of callers that want the same tools but have no LLM in the loop:

- internal web apps and back-office dashboards ("show this user's open tickets"),
- workflow engines, cron jobs, and integrations that call one tool deterministically,
- mobile or frontend apps that act *as the logged-in user*.

Those callers have three problems with the current surface:

1. **Protocol mismatch.** They want a plain HTTP/JSON call, not an MCP session,
   `initialize` handshake, and JSON-RPC envelope.
2. **Identity mismatch.** A `mk_*` key ([ADR-015](ADR-015-user-identity-model.md))
   identifies one principal. An app serving many users either shares one
   service key (every user gets the app's rights — over-privileged, unauditable
   per user) or asks each user to paste their personal key into the app
   (credential sprawl).
3. **No consent or scoping.** A user cannot grant an app "read Jira, nothing
   else" and later revoke it. There is no notion of an app at all.

## Decision
Introduce **Mavio Space**: a registry of **Apps** plus a **user-consent grant
model** and a **REST tool gateway**. An app acts on behalf of a user, and its
effective rights are the intersection of that user's RBAC and the scopes the
user granted the app. Every call still goes through the Router dispatch path,
so ADR-017 holds: Space is a second *face* of the Router, not a path around it.

### Model
| Entity | Fields (key) | Notes |
|---|---|---|
| `space_apps` | `id`, `workspaceId`, `name`, `ownerPrincipalId`, `type: confidential \| public`, `redirectUris[]`, `allowedScopes[]`, `status: active \| suspended`, `requiresApproval` | `public` = SPA/mobile, PKCE only, no secret. |
| `space_app_secrets` | `appId`, `hash` (SHA-256), `createdAt`, `lastUsedAt`, `revokedAt` | Shown once; at most 2 active for rotation (ADR-013 pattern). |
| `space_grants` | `appId`, `principalId`, `scopes[]`, `grantedAt`, `revokedAt` | One row per (app, user). Revoking it kills its tokens. |
| `space_tokens` | `jti`, `grantId`, `expiresAt`, `refreshHash` | Access token is short-lived (15 min); refresh token rotates. |

The app itself also gets a `principals` row with `type: "service"` so app-only
calls (no user, client-credentials) reuse the existing RBAC path unchanged.

### Scopes
Scopes are coarse and map onto existing RBAC resources (ADR-009):

- `tools:read` — list tools visible to the user.
- `server:<serverId>` — invoke any tool of that server.
- `tool:<serverId>.<toolName>` — invoke one tool.
- `effect:read | effect:write | effect:destructive` — upper bound on the tool
  side-effect label from ADR-029. Default granted set excludes `destructive`.

**Effective permission** for a call = `RBAC(user, tool:invoke, resource)`
**AND** `scopeAllows(grant.scopes, tool)` **AND** `effect(tool) ≤ grant.maxEffect`
**AND** `app.status == active`. Deny if any part fails. The user's RBAC is
always the ceiling: an app can never exceed the user who granted it.

### Auth flows
- **Authorization code + PKCE** (user-delegated, default). Mavio is the
  authorization server: `GET /space/oauth/authorize` shows a consent screen
  (app name, owner, requested scopes, tools they resolve to) → `POST
  /space/oauth/token`. Login reuses the existing OIDC / local-auth session.
- **Client credentials** (app-only, confidential apps). Token subject is the
  app's service principal; it has only the RBAC assignments an admin gave it.
- **Token exchange for upstream credentials** is unchanged: when a tool needs a
  per-user upstream token, the Router injects it from the ADR-018 vault for the
  *user* principal, never for the app.

Access tokens are JWTs (RS256, existing JWKS) with `sub=principalId`,
`azp=appId`, `grant=grantId`, `scope=...`. The Router guard learns one new
case: a token with `azp` resolves to `{ principal, app, grant }`.

### REST gateway
Versioned under `/space/v1`, JSON in/out, no MCP session:

| Method | Path | Behaviour |
|---|---|---|
| `GET` | `/space/v1/tools` | Tools visible under the effective permission; supports `?q=` (ADR-029 search index) and `?server=`. |
| `GET` | `/space/v1/tools/{serverId}.{tool}` | Input/output JSON Schema + `effect` label. |
| `POST` | `/space/v1/tools/{serverId}.{tool}:invoke` | Body = tool arguments. Calls `RouterService.callTool`. Returns `{ content, structuredContent?, isError, traceId }`. |
| `GET` | `/space/v1/openapi.json` | OpenAPI 3.1 generated from the caller's visible catalog, for client codegen. |

Error contract maps router failures to HTTP: `401` bad token, `403` RBAC/scope/effect
deny (body names which), `404` unknown tool, `409` approval pending, `422`
schema validation, `429` rate limit, `502` upstream failure, `504` timeout.
Idempotency: optional `Idempotency-Key` header, cached 24 h per (app, key) for
`write`/`destructive` tools.

Because invoke goes through `callTool`, the following apply with no new code:
result cap (ADR-029 item 1), audit `tool.invoke` (ADR-016, now with `appId`
and `grantId` fields), trace capture (ADR-020), session quota and loop guard
(ADR-025, one synthetic session per grant), rate limiting, metrics.

### Guardrails
- `destructive` scope requires the app to have `requiresApproval=false`, which
  only a workspace admin can set via the ADR-021 approval workflow.
- Rate limits keyed per app **and** per (app, user), so one noisy app cannot
  starve a user's agent traffic.
- Apps are created suspended-by-default in workspaces with
  `space.requireAppApproval: true`.
- Redirect URIs exact-match only; no wildcards.

### UI and SDK
- **Web UI → Space:** create app, manage secrets, see redirect URIs and scopes,
  list grants per app, suspend app. **My Apps** page for users: see and revoke
  their own grants.
- **`@mavio/sdk` space client** (TypeScript first): `createSpaceClient({ baseUrl,
  getToken })`, `tools.list()`, `tools.invoke(name, args)`, PKCE helper for
  browsers.

### Config
```yaml
space:
  enabled: false            # off by default
  requireAppApproval: true
  accessTokenTtl: 15m
  refreshTokenTtl: 30d
  defaultMaxEffect: write
```

## Options Considered

### Option A: Tell apps to use `/mcp` with a service `mk_*` key
| Dimension | Assessment |
|---|---|
| Complexity | Low (nothing to build) |
| Cost | Zero now; high security cost later |
| Scalability | Poor — one key for all users |
| Team familiarity | High |
| Reversibility | High |

**Pros:** no new surface. **Cons:** over-privileged shared key, no per-user audit,
no consent, apps must implement MCP JSON-RPC.

### Option B: Space — app registry + delegated grants + REST gateway over the Router (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Med–High (OAuth AS, consent UI, gateway) |
| Cost | New tables, new endpoints, security review |
| Scalability | Good — per-user tokens, per-app limits |
| Team familiarity | Med (OIDC/JWT already in codebase) |
| Reversibility | Med — `space.enabled=false` turns the surface off |

**Pros:** least privilege by construction, per-user audit, plain HTTP for apps,
reuses router pipeline. **Cons:** Mavio becomes an OAuth authorization server,
which is a security-critical component.

### Option C: Delegate the authorization server to an external IdP (Keycloak/Auth0) and only validate tokens
| Dimension | Assessment |
|---|---|
| Complexity | Med |
| Cost | Extra infra dependency for self-hosters |
| Scalability | Good |
| Team familiarity | Med |
| Reversibility | High |

**Pros:** no AS code to own. **Cons:** consent screen cannot show Mavio tool/scope
detail; scopes must be mirrored into the IdP; breaks zero-dependency install.
Kept as a later option: the guard validates any JWKS, so an external AS can
issue Space-compatible tokens.

### Option D: Generate a per-app MCP server instead of REST
Rejected: does not solve the protocol mismatch for non-AI apps.

## Trade-off Analysis
The core trade is owning an authorization server (B) against shipping an
over-privileged pattern (A) or adding an external dependency (C). Shared keys
undo the per-principal model of ADR-015 and ADR-018, so A is out. B wins over
C because the consent screen has to understand Mavio scopes and tools. We keep
the risk contained by implementing only the authorization-code+PKCE,
client-credentials, and refresh grants, with no implicit or password grant,
and by reusing the existing JWT signing keys and JWKS endpoint.

## Consequences
- **Easier:** any HTTP app can use Mavio tools as the user; per-user audit and
  revoke; OpenAPI codegen for clients.
- **Harder:** security surface grows (consent CSRF, redirect validation, token
  theft); needs a dedicated security review and tests for the auth flows.
- **ADR-017 clarification:** "Router-only" now means "Router dispatch only".
  `/mcp` and `/space/v1` are two ingress formats over the same pipeline.
- **Revisit:** when Option C demand appears; when scopes need to be
  finer-grained than tool level (argument-level policy goes to OPA, ADR-009).

## Implementation status
Items 1–2 landed. Access tokens are **opaque** `mst_*` values (SHA-256 hashed in
`space_tokens`), not JWTs as written above: revocation is a single row update and
grant revocation cascades to tokens without a denylist. JWT issuance can be added
later for stateless verification; the guard contract (`Principal.attributes.space`)
does not change. Client secrets are `mss_*`. Effective-permission check lives in
`@mavio/rbac` (`spaceScopeAllows`, `spaceEffectAllows`) and runs in
`RouterService` before RBAC (scope) and after effect resolution (effect ceiling).

Item 3 landed in `apps/server/src/space-oauth.ts` + `space-oauth.controller.ts`,
gated by `MAVIO_SPACE_ENABLED=true` (404 otherwise). `GET /space/oauth/authorize`
returns a JSON consent descriptor and `POST /space/oauth/authorize`
(`decision=approve|deny`) returns `{ redirect }`; the HTML consent page is item 7.
Consent requires a browser session cookie: bearer and Space tokens cannot
grant. PKCE S256 is mandatory for every code exchange, confidential or public.
Authorization codes (`msc_*`, 60 s) are single-use and a reused code revokes the
grant's tokens. Refresh tokens (`msr_*`) rotate on each use, and a reused one
revokes all tokens of the grant without removing consent. TTLs:
`MAVIO_SPACE_ACCESS_TTL` (900 s), `MAVIO_SPACE_REFRESH_TTL` (30 d),
`MAVIO_SPACE_CODE_TTL` (60 s).

Item 4 landed in `apps/server/src/space-gateway.ts` + `space-gateway.controller.ts`.
`/space/v1` accepts only `mst_*` bearer tokens: no session cookies (no CSRF
surface) and no `mk_*` keys, which keep using `/mcp`. Listing and describing
need `tools:read`; invoking does not. `RouterService.listVisibleTools` filters by
RBAC, grant scope and effect ceiling, so a listed tool is one a call would pass.
Invoke runs `RouterService.invokeAndReturn`. Router codes map to HTTP (`-32003`
403, `-32001` 404, `-32602` 422, `-32011`/`-32029` 429, `-32002`/`-32020` 409,
`-32010` 503, `-32000` 502), and a tool that ran but failed is `200` with
`isError: true`. The router has no input-schema validation, so `422` only covers
a non-object body. `Idempotency-Key` is optional for every effect, not only
write/destructive. It is stored in Redis per (app, user) for 24 h with a SET NX
pending marker, and it is fingerprinted on tool + canonical args, so reusing a
key with different input returns `422`. `5xx` and `429` results are not stored,
so a retry runs again. `traceId` is not returned yet: the router does not expose
it.

Item 7 landed. The admin API is under `/api/space`: app owners manage their own
apps, and `space:app.approve` (admin role) can activate, suspend or clear an app
for `effect:destructive`. `/api/space/me/grants` lists and revokes the user's own
consents. The web console has a consent page at `/space/consent` (browser hits on
`/space/oauth/authorize` redirect there via `MAVIO_WEB_URL`), an apps page and a
"My apps" page. Fix: `ApiKeyGuard` no longer accepts `mst_*` tokens, so a Space
token cannot reach `/api/*` with the user's full RBAC. In single-user mode
(`MAVIO_AUTH_MODE=single`) consent is given as the owner.

Item 5 landed in `RouterService.callTool`. Audit rows and traces carry `spaceAppId` and `spaceGrantId`, and calls
refused by authorization are now audited as `denied`. Metrics use a separate
`mavio_space_invocations_total{app,outcome}`, because an app label on the router metrics would multiply every
server and tool series.

Item 6: `GET /space/v1/openapi.json`, one path per visible tool. Item 8: `@mavio/sdk/space`; the package is
private until npm publishing is set up.

Item 9 was an internal review. It found and fixed: `effect:destructive` was honored without admin clearance on app-only
tokens, and withdrawing clearance did not reach existing tokens; an app used by an administrator was not held to its
scopes; hosted Spaces (ADR-034) ignored the app's scopes; and other sites could frame the consent page. PKCE
downgrade, redirect mismatch, code and refresh reuse, and revoked grants were already handled.

## Action Items
1. [x] Migration: `space_apps`, `space_app_secrets`, `space_grants`, `space_tokens`; repositories in `@mavio/registry`.
2. [x] Guard: resolve `azp` JWT to `{ principal, app, grant }`; effective-permission check (RBAC ∧ scope ∧ effect ∧ app active).
3. [x] OAuth endpoints: authorize (consent UI), token (code+PKCE, client_credentials, refresh rotation), revoke.
4. [x] REST gateway `/space/v1/tools*` over `RouterService.callTool` + HTTP error mapping + `Idempotency-Key`.
5. [x] Audit/metrics: add `appId`, `grantId` to `tool.invoke` events and Prometheus labels.
6. [x] OpenAPI 3.1 generation from the visible catalog.
7. [x] Web UI: Space admin pages + My Apps page.
8. [x] `@mavio/sdk` space client + PKCE helper + example (in `docs/SPACE.md`; no separate example app).
9. [x] Security review + tests: PKCE downgrade, redirect mismatch, scope escalation, revoked-grant token reuse, destructive without approval.
10. [x] Docs: `docs/SPACE.md`, update ADR-017 note, CHANGELOG.
