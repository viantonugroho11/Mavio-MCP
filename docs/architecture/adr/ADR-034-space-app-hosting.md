# ADR-034: Space app hosting — serve a Space's static web bundle inside Mavio, in a sandboxed frame

**Status:** Accepted (partially implemented; off by default)
**Date:** 2026-12-11
**Deciders:** Platform Architecture, Security, DevEx
**Depends on:** ADR-030 · **Relates:** ADR-015, ADR-017, ADR-021, ADR-033

## Context
[ADR-030](ADR-030-mavio-space.md) lets a registered app call MCP tools on behalf
of a user through `/space/v1`. The app itself, its HTML, CSS and JavaScript, lives
outside Mavio. Operators want the whole app to run inside the Mavio deployment:
one install, one domain, one place to see who uses the app and which tools it
calls.

The workbench project already runs this kind of app, called a Space. A Space is a
static page (one `index.html` plus assets) that Mavio serves from the same server
inside a sandboxed frame with an opaque origin. The page has no network access. It
calls tools only through an SDK bridge (`workbench.call`, `workbench.action`), and
the host decides every call with the viewer's (or, when delegated, the owner's)
credentials. Approval, delegation, routing and sharing are part of the same model.
We adopt that model here instead of a separate sites origin, so the two products
stay aligned and one review covers both.

Constraints:
- Page code must not reach the console session cookie (`mavio_sid`), the admin key,
  or other apps' tokens. The frame has no cookies and no tokens.
- A compromised page must not reach the Mavio API with the operator's rights. It
  can only ask the host for declared tools.
- The user must still consent to what the app can do. ADR-030 grants apply, and
  tool approval modes (below) are an extra layer on top of them.

## Decision
A Space may upload one static bundle (`index.html` plus assets). Mavio serves it
from `/s/<name>/app/<sig>/…` on the main origin, in an `<iframe sandbox>` with no
`allow-same-origin`, no `allow-popups`, and no `allow-top-navigation`. The frame's
origin is opaque, so it has no access to the portal's storage or cookies.

The page does not hold credentials. It sends requests to the host through a
`postMessage` bridge. The host:
1. checks the Space's declared tools and the viewer's grants,
2. applies the approval mode of each tool,
3. calls the registry tool with the viewer's connection (or the owner's, when
   delegated), and
4. returns only the result.

External apps that are not hosted in Mavio keep the ADR-030 path: `/space/v1` with a
Space token. Hosting adds no new API rights; a hosted Space is still a registered
Space with grants.

## Options Considered

### Option A: Serve bundles from the API origin at `/space/apps/<appId>/`, page calls `/space/v1` with a token
| Dimension | Assessment |
|---|---|
| Complexity | Low |
| Cost | None extra |
| Scalability | Fine for small bundles |
| Team familiarity | High |
| Reversibility | High |

**Pros:** One origin, simple deploy.
**Cons:** App JS runs on the same origin as `/mcp`, the console and `mavio_sid`.
A script in one app could read cookies or call the admin API. Needs strict cookie
scope and CSP on every response, which is easy to get wrong. The page also holds a
bearer token it can leak.

### Option B: Separate sites origin per deployment, page calls `/space/v1` with a token
| Dimension | Assessment |
|---|---|
| Complexity | Med |
| Cost | One more port or hostname (`MAVIO_SITES_URL`) |
| Scalability | Same as static files |
| Team familiarity | Med (ADR-033 already designs a sites origin) |
| Reversibility | High |

**Pros:** Cookies never reach the sites origin. CSP applies to a whole origin.
**Cons:** Second hostname or port in dev and Helm. The page still holds a token. CORS
on `/space/v1` must allow the sites origin.

### Option C: Sandboxed opaque-origin frame on the main server, page uses an SDK bridge (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Med |
| Cost | None extra; no second origin |
| Scalability | Same as static files |
| Team familiarity | High (the workbench Spaces model is already built and documented) |
| Reversibility | High |

**Pros:** The page holds no token and has no network access (`connect-src 'none'`).
Approval, delegation and rate limits live in the host, not in page code. One
serving path and one review for hosted apps and workbench-style Spaces.
**Cons:** The bridge is a new trust boundary: every message must be validated
(origin of the frame, declared tool names, parameter schema). Sandboxed frames
cannot open popups, so outbound links go through `openLink`, decided by the portal.

### Option D: Per-app subdomain (`<appId>.apps.example.com`)
| Dimension | Assessment |
|---|---|
| Complexity | High |
| Cost | Wildcard TLS and DNS |
| Reversibility | Medium |

**Cons:** Wildcard certificate and DNS for every self-hosted install. Too much for the
one-command install (ADR-032).

## Trade-off Analysis
Option C gives the strongest isolation without a second origin: the page cannot read
any credential, and every call is a host decision the operator can audit. The
trade-off is that Mavio must run a message bridge and keep its validation strict.
Option A and B keep the token in the page, which is the weakest point.

## Design sketch

### Upload and storage
- **Upload.** `POST /api/space/apps/:name/bundle` (owner, or admin with `space:admin`).
  Accepts `.zip` or `.tar.gz`. Limits: `maxBundleBytes` (default 50 MiB total, as
  in workbench), `maxFiles`, no symlinks, no paths that escape the bundle root, zip
  bomb ratio check.
- **Storage.** Extracted under `${MAVIO_HOME}/space-apps/<name>/<version>/`. Table
  `space_app_bundles` holds `name`, `version`, `sha256`, `active`, `created_at`.
  Activating a version is an atomic switch; old versions stay for rollback.
- **Serving.** `GET /s/<name>/app/<sig>/<path>`. `sig` is an HMAC of
  `space-app|<name>|<viewerId>|<exp>` with `SESSION_SECRET`, so a frame can load
  files without the session cookie. Only the active version is served. Unknown paths
  return 404 unless the manifest sets `spa: true`.
- **Assets.** Scripts, styles, images and fonts load only from the Space itself or
  inline. No CDNs, no web fonts. Short videos may ship in the bundle; large files
  stream with range requests (not `readFileSync`), per the workbench finding on video.

### Headers on every served file
- `Content-Security-Policy`: `default-src 'self'`; `connect-src 'none'`;
  `frame-ancestors` set to the portal origin only; no `unsafe-eval`.
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
- Caching: content hash in asset paths; `index.html` is `no-cache`.

### Bridge (`workbench`-style SDK, served as `/s/_sdk/mavio.js`)
- `mavio.call(integration, tool, args)`: tool must be in the Space's declared `tools`,
  else `TOOL_NOT_DECLARED`. Arguments containing `{{vault:…}}` are refused.
- `mavio.action(name, params)`: only for Spaces that declare `actions` (see Delegation).
- `mavio.route(path)` for in-page screens with shareable addresses;
  `mavio.openLink(url)` asks the portal, which decides whether to open the link.
- Messages are accepted only from the frame's `contentWindow`, checked by `event.source`.
- Rate limit: 60 calls per minute per viewer per Space (`RATE_LIMITED` beyond that).

### Approval (per tool, set by a person in the portal, never by the page)
- Read tools never ask. `write` tools default to **Always allow**; `destructive` and
  unlabelled tools default to **Ask first**.
- Ask first asks for confirmation each call. A call without confirmation is refused
  with `428 CONFIRMATION_REQUIRED`. Five confirmations in ten seconds pause the Space
  for that viewer.
- The page cannot change approval modes: no SDK call, and deploy or update does not
  touch them.
- Settings are kept per tool name, so re-adding a tool restores each viewer's choice.
- Changing the declared tools or the bundle's `requestedScopes` sets the Space back to
  "needs re-consent". Allowing "Allow all" on a destructive tool also requires
  re-consent on every change, including page-only redeploys.

### Delegated access (owner's connections)
- Off by default. When on, viewers do not choose approval: the owner's settings are
  the policy, shown read-only to viewers.
- Tightening applies at once. Loosening asks each viewer to approve again, and until
  they do their calls answer `CONSENT_REQUIRED`.
- A delegated Space must use **actions**, not raw `call`. An action is a named,
  server-side wrapper: the page sets only declared parameters, the server fixes every
  other argument, filters rows to the viewer, and returns only the chosen columns.
  Actions are JSON, written by an agent, and confirmed by the owner in the portal before
  they are lent.
- Changing a delegated Space's actions pauses it until the owner confirms, and asks
  every viewer to approve again.

### Access and sharing
- Visibility: `private`, `org`, or `users` (email list). Admins can list and delete
  every Space but cannot open one they were not granted.
- Viewers can request access; the owner approves or rejects (maker-checker). Deleting a
  Space closes its open requests in the same transaction.

### Audit
- `space.bundle.upload`, `space.bundle.activate`, `space.bundle.delete`,
  `space.app.open`, `space.tool.call`, `space.approval.change`, `space.delete`, with
  `sha256` and version where relevant. A failed audit write is logged and does not
  undo the action.

## Consequences
- App owners can ship a whole UI without running their own host.
- Page code never holds a credential; the operator sees every call in one audit trail.
- Bundles are untrusted code. The frame origin must never gain access to the portal or
  admin endpoints, and CSP or bridge changes need a security review.
- The bridge is a new surface to test (message forgery, undeclared tools, parameter
  smuggling). Tests are listed below.
- External ADR-030 apps are unchanged. Hosted Spaces and external apps now use two
  paths: the bridge for hosted pages, `/space/v1` with a token for everything else.
  Keep this explicit in `docs/SPACE.md`.
- Revisit when a bundle needs server-side code. That is a separate, much larger decision
  (sandboxed workers, ADR-008) and out of scope here.

## Implementation status (2026-12-23)
The server side shipped behind `MAVIO_SPACE_HOSTING_ENABLED`: upload, activation, signed sandboxed serving, page SDK, approval
modes, sharing, delegation and actions. Hosted calls are limited to the app's approved scopes and recorded with the app ID.
"Always allow" on a destructive tool applies to the owner only, unless the Space is delegated.

Open: the console has no upload page and no page that shows the frame; viewers are not asked again when delegation is
turned on or a new bundle declares more tools; `requestedScopes` and `spa` in the manifest; limits are fixed in code;
Helm values. Hosting stays off by default until these are done.

## Action Items
- [x] Schema: `space_app_bundles` (name, version, sha256, active, created_at).
- [ ] Config: `space.hosting.enabled`, `maxBundleBytes`, `maxFiles`, `spa` in manifest.
- [x] Upload endpoint with zip/tar safety checks (traversal, symlinks, zip bombs, size).
- [x] Sandboxed serving at `/s/<name>/app/<sig>/…` with the CSP and header set above.
- [x] Bridge `mavio.js`: origin check, declared-tool check, rate limit, `route`, `openLink`.
- [x] Approval modes per tool and confirmation flow (`428 CONFIRMATION_REQUIRED`).
- [ ] Delegated access with actions, and re-consent on tightening/loosening.
- [ ] Manifest: `requestedScopes`, `tools`, `actions`, `spa`; re-consent on change.
- [ ] Console: upload, activate and rollback page under Space admin.
- [ ] Tests: traversal, symlink, zip bomb, frame cannot read cookies or call `/mcp`,
  undeclared tool refused, forged `postMessage` rejected, CSP present, sig expiry.
- [ ] Security review before enabling by default.
- [ ] Docs: `docs/SPACE.md` hosting section and Helm values.
