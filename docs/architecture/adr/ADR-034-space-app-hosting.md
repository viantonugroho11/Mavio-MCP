# ADR-034: Space app hosting — serve a registered app's static web bundle inside Mavio

**Status:** Proposed
**Date:** 2026-12-11
**Deciders:** Platform Architecture, Security, DevEx
**Depends on:** ADR-030 · **Relates:** ADR-015, ADR-017, ADR-021, ADR-033

## Context
[ADR-030](ADR-030-mavio-space.md) lets a registered app call MCP tools on behalf
of a user through `/space/v1`. The app itself, its HTML, CSS and JavaScript, lives
outside Mavio. Operators want the whole app to run inside the Mavio deployment:
one install, one domain, one place to see who uses the app and which tools it
calls.

Today Mavio serves no user-supplied static files. [ADR-033](ADR-033-builtin-tools.md)
item 4 proposes a `deploy_file` tool and a sites origin, but it is scoped to
tools that agents call, not to apps registered in Space. Mixing the two would tie
app hosting to an approval flow for every file write, which an app bundle does
not need.

Constraints:
- Browser code from a Space app must not reach the console session cookie
  (`mavio_sid`), the admin key, or other apps' tokens.
- A compromised bundle must not reach the Mavio API with the operator's rights.
- The user must still consent to what the app can do (ADR-030 grants apply
  unchanged).

## Decision
Each Space app may upload one static bundle (`index.html` plus assets) that Mavio
serves from a dedicated origin. The app calls `/space/v1` with a Space token, as
ADR-030 already defines. Hosting does not add any new API rights: a hosted app is
still a registered Space app with grants.

## Options Considered

### Option A: Serve bundles from the API origin at `/space/apps/<appId>/`
| Dimension | Assessment |
|---|---|
| Complexity | Low |
| Cost | None extra |
| Scalability | Fine for small bundles |
| Team familiarity | High |
| Reversibility | High |

**Pros:** One origin, no extra DNS. Simple deploy.
**Cons:** App JS runs on the same origin as `/mcp`, the console and `mavio_sid`.
A script injected into one app could read cookies or call the admin API. Needs
strict cookie scope and CSP on every response, and that is easy to get wrong.

### Option B: Separate sites origin per deployment (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Med |
| Cost | One more port or hostname (`MAVIO_SITES_URL`) |
| Scalability | Same as static files |
| Team familiarity | Med (ADR-033 already designs a sites origin) |
| Reversibility | High |

**Pros:** App code is cross-origin to the API and console. Cookies of
`mavio_sid` are never sent there. CSP and sandbox apply to a whole origin.
Same design as ADR-033 item 4, so the code is shared.
**Cons:** Needs a second hostname or port in dev and in Helm. CORS on
`/space/v1` must allow the sites origin, and only that origin.

### Option C: Per-app subdomain (`<appId>.apps.example.com`)
| Dimension | Assessment |
|---|---|
| Complexity | High |
| Cost | Wildcard TLS and DNS |
| Scalability | Good isolation |
| Team familiarity | Low |
| Reversibility | Medium |

**Pros:** Strongest isolation between apps.
**Cons:** Wildcard certificate and DNS for every self-hosted install. Too much for
the one-command install (ADR-032).

## Trade-off Analysis
Option B gives most of the isolation of Option C with one extra origin instead of
wildcard DNS. It also reuses the sites origin from ADR-033, so the two ADRs share
one static-serving path. Option A is cheaper but puts app code next to the admin
surface, which fails the constraint on cookies and admin rights.

## Design sketch
- **Upload.** `POST /api/space/apps/:id/bundle` (admin, `space:admin` or app owner).
  Accepts a `.zip` or `.tar.gz`. Limits: `maxBundleBytes` (default 20 MiB), file
  count, no symlinks, no paths that escape the bundle root.
- **Storage.** Extracted under `${MAVIO_HOME}/space-apps/<appId>/<version>/`. A row
  in `space_app_bundles` holds `app_id`, `version`, `sha256`, `active`. Activating
  one version is an atomic switch; old versions are kept for rollback.
- **Serving.** `GET <sites>/<appId>/<path>`. Only the active version. `index.html`
  for directory paths. Unknown paths return 404, not the SPA fallback unless the
  manifest sets `spa: true`.
- **Headers on every response.**
  - `Content-Security-Policy`: `default-src 'self'`; `connect-src` limited to the
    API origin for `/space/v1`; no `unsafe-eval`; `frame-ancestors 'none'`.
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
  - `Cache-Control` with content hash in the path for assets.
- **Cookies.** The sites origin never receives `mavio_sid` or admin headers. The
  app authenticates to `/space/v1` with the OAuth token from ADR-030, stored by
  the app itself (in memory or `sessionStorage`), never in a cookie on the sites
  origin.
- **Consent.** Uploading a bundle does not grant anything. Users still approve
  the app through the ADR-030 consent screen. A bundle that changes
  `requestedScopes` in its manifest sets the app back to "needs re-consent".
- **Audit.** `space.bundle.upload`, `space.bundle.activate`,
  `space.bundle.delete` in `audit_logs`, with `sha256` and version.

## Consequences
- App owners can ship a whole UI without running their own host.
- Operators get one place to enforce CSP, size caps and retention.
- Bundles are untrusted code: the sites origin must never grow admin endpoints, and
  CSP changes need a security review.
- The sites origin becomes a required service for any Space app that uses hosting.
  Self-hosters without a second port must set it up before the feature works.
- Revisit when a bundle needs server-side code. That is a separate, much larger
  decision (sandboxed workers, ADR-008) and out of scope here.

## Action Items
- [ ] Schema: `space_app_bundles` (app_id, version, sha256, active, created_at).
- [ ] Config: `space.hosting.enabled`, `space.hosting.sitesUrl`, `maxBundleBytes`, `maxFiles`.
- [ ] Upload endpoint with zip/tar safety checks (path traversal, symlinks, zip bombs, size).
- [ ] Sites origin serving with the CSP and header set above; shared with ADR-033 item 4.
- [ ] CORS on `/space/v1` allows only `sitesUrl`.
- [ ] Manifest: `spa`, `requestedScopes`; re-consent when scopes change.
- [ ] Console: upload and activate/rollback page under Space admin.
- [ ] Tests: traversal, symlink, cookie not sent to sites origin, CSP present, cross-app token rejected.
- [ ] Security review before enabling by default.
- [ ] Docs: `docs/SPACE.md` hosting section, Helm values for the sites origin.
