# Changelog

All notable changes to Mavio-MCP land here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Changed
- With OPA or Cedar, policies now get the `workspace`, `project` and `server` for server, import, playground and Space endpoints, where
  most of them used to get an empty resource. For lists the policy is asked twice: for everything, then for the caller's workspace.

### Fixed
- Roles limited to a workspace, project, server or tool work on the admin API. They got `403` on almost every endpoint, including for
  administrators whose role came from the sign-in policy. What still needs an unlimited role is listed in [docs/API.md](docs/API.md#rbac).
- Comparing two snapshots checks that both belong to the server in the path.

### Security
- Updated `zod` in the documentation site.

## [1.15.0] — 2026-12-23

### Upgrade notes
- **Stdio servers no longer see Mavio's environment.** They used to receive all of it, including the admin key and vault keys. Put what a server needs
  in its `env`, or list variable names in `MAVIO_STDIO_INHERIT_ENV`.
- **Stdio servers keep running between calls** within an MCP session, up to 32 processes in total. See `router.stdio`.
- **Plugins are off until enabled again**, and must be built for plugin API `2.0.0`.
- An MCP session can be used only by the principal that opened it.
- Event routes for Kafka or NATS are refused unless that broker is configured. Routes already approved start reading once it is.

### Added
- `mavio bridge -- <command>`: serve a stdio MCP server over Streamable HTTP without a Mavio server.
- Kafka and NATS JetStream event routes, with `match.filter`.
- MCP resources: `resources/list`, `read`, `subscribe` and `unsubscribe` for upstream MCP servers. Turn them on per server with
  `PUT /api/servers/:id/resources`. Adds the `resource:read` permission to the owner, admin, developer and tool.invoker roles.
- Plugins can add importers and tool-call middleware; what they registered used to be ignored. Each runs in its own restricted process.
- `shared` mode for stdio servers that keep no state.
- `ping`, and Streamable HTTP upstream servers that require a session.

### Fixed
- A stdio server that wrote a lot to stderr stopped answering.
- Per-user credentials were not sent to Streamable HTTP servers.
- Calls in flight finish on `SIGTERM`, for up to 5 seconds.
- Submitting an event route again now changes its source type and principal.
- Notifications from clients got a JSON-RPC error as a reply.

### Security
- Event routes that read from a broker cannot be run over HTTP.
- Broken upstream SSE connections no longer stop the server.

## [1.14.0] — 2026-12-23

### Upgrade notes
- **Space apps can lose access.** An app now needs admin clearance to run destructive tools even with tokens it already has, and
  is held to its scopes when the user is an administrator. Hosted Spaces are held to the app's `allowedScopes`; add the
  servers they use before upgrading.
- **Different errors for bad arguments.** A call that cannot be built, such as one missing a path parameter, now returns
  JSON-RPC `-32602` (HTTP `422` on `/space/v1`). It used to be sent to the backend or return `-32000` (`502`).
- MCP tools that fail upstream now return `isError: true`. They used to look successful.
- Import OpenAPI and MCP servers again to get schema drift detection.

### Added
- `mavio_execute_tools`: run up to 16 tools at once, or chain up to 8 steps that use each other's results.
- `router.toolSurface` (`flat`, `meta` or `auto`): list four meta-tools instead of the whole catalog. Default is unchanged.
- Audit rows, traces and `mavio_space_invocations_total` name the Space app behind a call. Refused tool calls are audited.
- `GET /space/v1/openapi.json`, a TypeScript client in `@mavio/sdk/space`, and a [Space guide](docs/SPACE.md).
- Schema drift detection for OpenAPI and MCP tools, with `mavio_schema_drift_total`.
- OPA and Cedar policies receive the tool's effect as `resource.effect`.

### Fixed
- Traces name the stage that failed, and keep the request when the backend cannot be reached.
- Bad arguments no longer count against a server's circuit breaker.
- `mavio_breaker_state` always showed closed; it now shows the worst state of the server's accounts.
- Row filters in hosted Space actions always failed.
- The README example for `/space/v1` sent arguments in the wrong shape.

### Security
- Other sites can no longer show the console in a frame, which protects the Space consent page.
- "Always allow" for a destructive tool in a hosted Space applies only to its owner, unless the Space is delegated.

## [1.13.2] — 2026-12-23

### Upgrade notes
- **Old data is now deleted.** Audit rows older than 90 days and traces older than 7 days are removed,
  starting about a minute after the first boot. To keep them, set `audit.retentionDays: 0` and
  `trace.retentionDays: 0` in `mavio.config.yaml` **before upgrading**.
- **Review role assignments made through the API with a `scope` object.** `scope` was ignored, so those
  roles apply everywhere. Existing rows are not changed: delete them and assign the role again.
- Import OpenAPI servers again if their spec has a relative server URL or uses `$ref` for request
  bodies or parameters.

### Added
- Hourly retention job for audit rows, traces and expired Space codes and tokens. One replica runs it
  at a time.
- Metrics for retention runs, deleted rows and failed trace writes. Failed trace writes are also logged
  at a limited rate; they used to be dropped silently.

### Fixed
- `POST /api/rbac/assignments` honors the documented `scope` object.
- Per-user credentials and upstream OAuth tokens reach the backend again; since 1.13.0 they were looked
  up but not sent, for every server type. OpenAPI backends also receive configured headers. Traces record the names of these headers, never the values.
- OpenAPI import resolves relative server URLs, path-level parameters and `$ref` parameters, bodies
  and schemas.
- The console shows referenced schemas and uses them for starting arguments in the playground.
- Stopping one replica no longer deletes the MCP sessions the others are serving, and pushes reach the
  replica that holds the stream.
- The configuration docs showed `db:`, which the server rejects; the key is `database:`.

## [1.13.1] — 2026-12-23

Security release. Upgrade if anyone else can reach your server.

### Security
- **Anonymous tool calls on `/mcp` are rejected.** A missing or invalid credential on `POST /mcp`
  or `/mcp/ws` was treated as "no principal", and the router allowed those calls, even with
  `MAVIO_ADMIN_API_KEY` set. All MCP endpoints now answer `401`, and the router denies calls
  without a principal.
- **`/admin/sessions` requires `workspace:admin`.** It had no authentication and exposed session ids.
- **No implicit root.** Without `MAVIO_ADMIN_API_KEY`, `multi` mode treated every request as root.
- WebSocket upgrades that need no credential (single-user or dev-open mode) check `Origin`.
- Marketplace downloads reject unsigned plugins when a public key is configured.
- Traces redact the client response, more secret key names (`access_token`, `client_secret`, `apiKey`…)
  and secrets inside JSON text. Traces stored before this release are not rewritten.
- Trace detail and replay check permission on the trace's own server and tool.
- Patched `cross-spawn`, `dompurify`, `es-toolkit`, `katex`, `minimatch`, `parse5`, `protobufjs` and `vite`.

### Changed
- **Breaking:** MCP clients must send `Authorization: Bearer <key>` to `/mcp`, `/mcp/sse` and `/mcp/ws`,
  except in single-user mode.
- **Breaking:** running without an admin key for local development now needs `MAVIO_DEV_OPEN=1`,
  which also binds the server to `127.0.0.1` unless `MAVIO_HTTP_HOST` is set.
- Replaying a trace whose arguments contain redacted secrets returns `400`.

## [1.13.0] — 2026-12-22

### Added — Multiple accounts per MCP server
- One server can hold several child accounts (for example Grafana prod and staging) without
  registering the same tool twice. Each account has its own endpoint overrides and its own
  per-user credential. Tool definitions stay on the server.
- Accounts API: `GET|POST /api/servers/:id/accounts`, `PATCH|DELETE /api/servers/:id/accounts/:accountId`.
  Reads need `server:read`; changes need `server:admin`. Header and env values are never returned.
- Per-account credentials: `GET|PUT|DELETE /api/servers/:id/accounts/:accountId/credential`.
- Agents pick an account with `serverId@accountId.toolName`. Calls without the selector use the default account.
- Console: an Accounts panel on the server's Connection tab lists accounts, with add, set default,
  enable/disable, delete, and Connect/Manage per account for servers that take per-user credentials.
- Circuit breaker and rate limit are per account, so one account's failures or traffic do not affect another.
- `POST /api/servers/:id/accounts/:accountId/test` checks one account live (tools/list with the caller's credential, 10 s timeout).
- Console: Test and Edit per account. Edit changes the endpoint and headers/env as JSON; stored secrets stay when left masked.
- `mavio_list_servers` includes a server's enabled accounts when it has more than one, so agents can pick one.

### Changed
- Existing servers get one `default` account on upgrade. Existing per-user credentials move to that account
  (provider id `user-key:<serverId>` becomes `user-key:<accountId>`). No client changes are needed.

## [1.12.0] — 2026-12-12

### Added — Per-user credentials for MCP servers
- A server can declare `metadata.userCredential` so each user brings their own API key
  or env vars (for example `GRAFANA_URL` and `GRAFANA_SERVICE_ACCOUNT_TOKEN`) instead of
  one shared by the admin. Field names are data per server, not hardcoded.
- Values are stored per user in the existing encrypted vault (provider id
  `user-key:<serverId>`). Secret fields are write-only. They are injected as env (stdio)
  or headers (http-style) on that user's calls only.
- A call without the user's credentials returns JSON-RPC `-32021` instead of going out
  unauthenticated.
- `GET|PUT|DELETE /api/servers/:id/credential` manages the caller's own credentials.
  `PUT /api/servers/:id/user-credential-spec` (`server:admin`) turns it on for an
  existing server. Every `/api/imports/*` call accepts `userCredential`.
- Console: servers page is now a card grid with All, Connected and Available tabs. A
  Connect button opens a modal for the user's own details. The Import form gains a
  per-user key option and the server page an admin panel to enable it.

### Fixed
- Saving a credential as the single-user `owner` failed on the vault foreign key because
  that principal had no row. The principal is now created before the insert.
- Console dialogs, including Delete, were anchored to the top-left corner.

## [1.11.0] — 2026-12-12

### Changed — Builtin site tools renamed
- Jots are now artifacts: `mavio_deploy_artifact`, `mavio_update_artifact`,
  `mavio_list_artifacts`, `mavio_list_artifact_files`, `mavio_delete_artifact`.
  Routes (`/j/<name>/`) and config keys (`jots`) are unchanged.
- Spaces are now sites: `mavio_deploy_site`, `mavio_update_site`, `mavio_list_sites`,
  `mavio_list_site_files`, `mavio_delete_site`. Routes (`/s/<name>/`) and config keys
  (`spaces`) are unchanged.
- Breaking for clients that call the old `mavio_*_jot` and `mavio_*_space` names.

## [1.10.0] — 2026-12-12

### Added — MongoDB, Redis and Kafka sources
- MongoDB: `find_<collection>` and `count_<collection>` per collection. Filters are
  equality only; keys starting with `$` or containing `.` are refused. No write path.
- Redis: `redis_get` (returns the value by type: string, hash, list, set, zset) and
  `redis_scan` (SCAN, never KEYS). No write path.
- Kafka: `kafka_list_topics` and `kafka_read_topic`. Reads the first N messages from
  the beginning using a throwaway consumer group. Offsets are not committed.
- Endpoints `POST /api/imports/mongodb`, `/redis`, `/kafka`, with the same approval
  flow as the other import kinds. Health probes for all three.
- CLI: `mavio import mongodb|redis|kafka`.
- Console: the Database form now lists MongoDB, Redis and Kafka next to the SQL engines.

### Added — More SQL engines
- MySQL (`mysql2`) and SQLite (`better-sqlite3`) join PostgreSQL. Pick the engine with
  `--dialect` in the CLI or the Database field in the console. SQLite takes a file path
  or `sqlite:///path`.
- Read-only transactions on each engine: `READ ONLY` on PostgreSQL and MySQL,
  `query_only` on SQLite.

### Added — stdio environment variables
- The stdio transport in the MCP import form has an Environment variables field
  (`KEY=VALUE` per line). The server already accepted `env`; the form now sends it.

### Known gaps
- MongoDB and Redis were exercised against local servers. SQLite has a local smoke test
  only. MySQL and Kafka have not been run against a live server or broker.
- The CLI commands for MongoDB, Redis and Kafka have not been run against a server.
- Kafka reads spin up a new consumer per call, which is slow on busy clusters.
- SQLite writes are blocked by the query path, not by a separate permission check.

## [1.9.0] — 2026-12-11

### Added — Built-in tools for Files, Jots, Spaces and Browser
- Files: `mavio_files_list`, `mavio_files_stat`, `mavio_files_read`,
  `mavio_files_write`, `mavio_files_delete`. Paths stay inside the configured root;
  deleting a folder is refused.
- Jots and Spaces: `mavio_deploy_*`, `mavio_update_*`, `mavio_list_*`,
  `mavio_list_*_files`, `mavio_delete_*` for each. A site must include `index.html`.
- Public static serving at `/j/<name>/` and `/s/<name>/`, enabled per config
  block. No auth is applied to either route.
- Browser (fetch-only): `mavio_browser_navigate`, `mavio_browser_read_text`,
  `mavio_browser_tabs`. Hosts must be on `builtin.browser.allowHosts`. No JavaScript
  runs, and tabs are held in process memory (max 20).
- Config keys: `builtin.tools.files`, `builtin.tools.jots`, `builtin.tools.spaces`,
  `builtin.tools.browser`.

### Added — Default MCP servers
- `mavio.config.example.yaml` ships github, bitbucket and grafana entries.
  Credentials come from `${VAR}` env references. Entries register as pending until
  approved.

### Known gaps
- Browser tools do not render JavaScript. Single-page apps return an empty shell.
- `mavio_files_presign` is not implemented.
- Vault is not implemented.
- The `/j` and `/s` routes have not been exercised against a running server.

## [1.8.0] — 2026-12-11

### Added — Space app hosting (ADR-034, slices 1–5)
- Static app bundles: upload a tar, versioned, one active version per app.
  Traversal, links, unsupported entry types and zip bombs are refused; the
  bundle is extracted to a staging folder and renamed into place.
- Sandboxed serving: apps load in an opaque-origin iframe from signed,
  per-viewer URLs, with CSP `connect-src 'none'`.
- Bridge: the page calls `mavio.call` and `mavio.route` through postMessage.
  Only tools declared in the manifest are callable; `{{vault:…}}` references
  are refused; 60 calls per minute per viewer and Space.
- Tool approval modes: read never asks, write defaults to auto, destructive
  or unlabelled defaults to ask.
- Sharing: visibility `private` / `org` / `users`, shares per email, access
  requests with an owner decision (no self-approval).
- Delegated Spaces: actions run as the owner; raw tool calls are refused
  (`ACTIONS_ONLY`).
- Owner panel on the Space app page.

### Fixed
- `pnpm-lock.yaml` regenerated so `pnpm install --frozen-lockfile` passes;
  the Vercel docs build failed on the old lockfile.

### Known gaps
- Principals do not carry an email yet, so email shares, row filters and
  access requests fail closed.
- The bridge host does not forward `action` calls to the server yet.

## [1.7.0] — 2026-12-11

### Added — Built-in tools (ADR-033, items 1–3)
- `mavio-builtin` virtual server: default tools that work without importing
  anything. Tools are named `mavio-builtin.<tool>` and go through the same
  router path as imported tools (RBAC, labels, rate limit, audit, traces).
- `http_fetch` (GET/HEAD), `file_read` / `file_write` (inside a root folder)
  and `time`. Each tool is off until enabled under `builtin.tools` in YAML.
- `http_fetch` only reaches hosts on `allowHosts` and blocks private
  addresses. File tools refuse paths that leave their root.

### Changed — Console redesign
- Graphite dark theme, new pages and components (`apps/web`); design notes in
  `docs/design/console-redesign.md`. No backend changes.
- Flatter console after sign-in.

### Fixed
- Inspector passes the test step when a package has no tests.
- CI: pnpm action setup conflict, frozen-lockfile check, release macOS runner.
- Vercel: build points at `apps/web` in the monorepo.

### Dependencies
- Bumped `ws` to 8.23.0 and `vitest` to 4.1.11.

## [1.6.0] — 2026-11-30

### Added — Install without the repo (ADR-032, item 8)
- **npm:** `npm i -g mavio-mcp` installs the `mavio` command (the `@mavio`
  npm scope is not ours, so the package is `mavio-mcp`). Published with
  provenance when the `NPM_TOKEN` secret is set.
- **Binaries:** standalone `mavio` for macOS and Linux (x64, arm64), built
  with Node single executable applications and attached to each release
  with `SHA256SUMS`.
- **`install.sh`:** `curl -fsSL …/install.sh | sh` downloads the binary for
  this OS and CPU, verifies its checksum, installs to `~/.mavio/bin` and
  prints the `PATH` line. `MAVIO_VERSION`, `MAVIO_INSTALL_DIR`,
  `MAVIO_DOWNLOAD_BASE` options.
- The release workflow now also builds the binaries, creates the GitHub
  Release from this changelog and publishes to npm.

### Added — One-command install (ADR-032, items 1–5)
- `mavio up` starts Postgres, Redis, the server and the console with Docker.
  First run creates `~/.mavio` (or `MAVIO_HOME`) with a config and generated
  secrets in `.env` (mode 0600): Postgres password, admin API key and vault
  keyring. Ports are published on `127.0.0.1` only. `--single-user`,
  `--port`, `--web-port` are remembered.
- `mavio down [--volumes]`, `status`, `logs [service] [-f]`, `open`,
  `doctor`, `init`, `--version`. `mavio import pending|approve|reject`.
- The CLI loads `~/.mavio/.env`, so `mavio import …` and `mavio servers …`
  work from any folder without passing a key.
- `@mavio/cli` is bundled into one file with tsup and ready to publish.
- Server runs migrations on boot under a Postgres advisory lock;
  `MAVIO_AUTO_MIGRATE=false` turns it off.
- `GET /healthz` (liveness) and `GET /readyz` (Postgres and Redis).
- Web console image (`deploy/docker/web.Dockerfile`, Next.js standalone)
  and a release workflow that pushes multi-arch `mavio-server` and
  `mavio-web` images to GHCR on every `v*` tag.

### Changed
- The console reads `MAVIO_API_URL`, `MAVIO_INTERNAL_API_URL` and
  `MAVIO_AUTH_MODE` at run time, so one image serves any setup.
  `NEXT_PUBLIC_*` still work for `next dev`. Middleware runs on the Node
  runtime.

### Fixed
- Server image: wrong config variable (`MAVIO_CONFIG` instead of
  `MAVIO_CONFIG_PATH`), failing `useradd`, and a build step that compiled
  unrelated apps.
- `/healthz` and `/readyz` were documented but did not exist.

## [1.5.0] — 2026-11-30

### Added — Mavio Space (ADR-030, items 1–4 and 7)
Regular apps (not AI agents) can call MCP tools over REST on behalf of a
user. Off by default; enable with `MAVIO_SPACE_ENABLED=true`.
- **Apps, grants and tokens.** Tables `space_apps`, `space_app_secrets`,
  `space_grants`, `space_tokens`, `space_auth_codes`,
  `space_refresh_tokens`. Opaque tokens: `mst_` access, `mss_` client
  secret (at most 2 active, rotatable), `msc_` code, `msr_` refresh.
- **Effective access** = the user's RBAC ∧ the scopes the user granted ∧ an
  effect ceiling ∧ app active. Granting `effect:destructive` needs admin
  approval. Grant scope is checked before RBAC; the effect ceiling after
  the tool's effect is resolved.
- **OAuth 2.1 server.** `GET/POST /space/oauth/authorize` (consent needs a
  browser session), `POST /space/oauth/token` (authorization code with
  mandatory PKCE S256, rotating refresh tokens, client credentials for
  confidential apps), `POST /space/oauth/revoke` (RFC 7009). Reusing a code
  or refresh token revokes the grant's tokens. TTLs via
  `MAVIO_SPACE_ACCESS_TTL`, `MAVIO_SPACE_REFRESH_TTL`, `MAVIO_SPACE_CODE_TTL`.
- **REST gateway** `/space/v1`: `GET /tools`, `GET /tools/{server}.{tool}`,
  `POST /tools/{server}.{tool}:invoke`. Runs through the normal router, so
  RBAC, rate limits, audit and traces apply. Optional `Idempotency-Key`
  stored in Redis for 24 h per app and user. Accepts only `mst_` tokens.
- **Admin API** `/api/space` (apps, secrets, activate/suspend, allow
  destructive, revoke grants) and `/api/space/me/grants` for users. New
  RBAC actions `space:app.create`, `space:app.approve`.
- **Console:** consent page, apps list, app detail, *My apps*.

### Added — Sign-in
- **Single-user mode** (`MAVIO_AUTH_MODE=single` on the server,
  `NEXT_PUBLIC_MAVIO_AUTH_MODE=single` on the web). Requests without
  credentials act as the owner; credentials that are sent are still
  checked. The server binds to `127.0.0.1` unless `MAVIO_HTTP_HOST` is set,
  and CORS/CSRF accept only trusted console origins
  (`MAVIO_TRUSTED_ORIGINS`, `MAVIO_WEB_URL`). The console skips sign-in.
- **Domain-restricted OIDC sign-in (ADR-031, items 1–3, 5–6).**
  - New `auth.oidc` config block: per-provider `policy`
    (`allowedDomains`, `requireHostedDomain`, `requireVerifiedEmail`,
    `defaultRole`, `hdHint`) and an `admins` email → role list. Providers
    declared in YAML are seeded at startup and cannot be edited or deleted
    through the API (409).
  - Admission is checked before any principal, role or session is created.
    `requireHostedDomain` trusts only Google's `hd` claim, so personal
    gmail.com accounts are rejected. Admin emails must pass the domain check
    and be verified.
  - The policy's role is re-synced on every sign-in. New column
    `role_assignments.source` (`manual` | `oidc-policy`) keeps roles granted
    by hand. A failed sync refuses the sign-in.
  - Denied sign-ins are audited as `auth.oidc.login` with `outcome: denied`.
  - `hd` hint sent to Google when `hdHint` is set.
- **Continue with Google** button for providers whose issuer is
  `accounts.google.com`. Commented example in `mavio.config.example.yaml`
  and `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env.example`.

### Changed
- **Console redesign:** new palette and type, left-rail navigation,
  dashboard with route strip and status lamps, split sign-in page without
  navigation.
- OIDC sign-in failures redirect to `/login?error=<code>` on the console
  instead of returning JSON; the page shows a plain message. Successful
  sign-in returns to the console origin (`MAVIO_WEB_URL`).
- `MAVIO_OIDC_DEFAULT_ROLE` is deprecated in favor of
  `auth.oidc.providers[].policy.defaultRole`; it stays as a fallback.
- README rewritten.

### Fixed
- Server crashed on startup: import cycle between the inspector module and
  controller (`INSPECTOR_SERVICE` read before initialization).
- Server failed to start: `McpSessionStore` could not be injected; now
  provided through a factory.
- The servers page always returned 401 for signed-in users; it now forwards
  the session cookie.

### Security
- `ApiKeyGuard` accepted Space `mst_` tokens on `/api/*`; it now rejects
  them.
- Any Google account could sign in, and `MAVIO_OIDC_DEFAULT_ROLE` was granted
  before any check. Admission now runs first (see above).

### Migration
- Run `pnpm --filter @mavio/registry migrate`. It adds the Space tables and
  `role_assignments.source` (existing rows become `manual`).
- No config change is required. Without `auth.oidc`, OIDC providers behave
  as before.

## [1.4.0] — 2026-11-16

### Added — Streamable HTTP sessions (ADR-024, ADR-025, ADR-027)
- **Resumable streams (ADR-024).** Every SSE event carries a stable
  `id: <streamId>:<seq>`. A client reconnecting `GET /mcp` with
  `Last-Event-ID` gets the events it missed. `MemoryEventStore` ring buffer
  (1000 events, 10 min TTL, 256 KiB per event); trimmed history replays with
  a `mavio/replay_gap` warning, oversized events with `mavio/oversized_event`.
  New counters `mavio_stream_replay_total`, `mavio_stream_replay_gap_total`.
- **Session as operational unit (ADR-025).** Each Streamable HTTP session
  keeps call/error counts, bytes in/out, `clientInfo` from `initialize` and
  labels. Optional limits `maxCalls`, `maxCallsPerMinute`, `maxDuration` and a
  loop guard (same tool + same arguments N times in a window), all off by
  default, return JSON-RPC `-32029` (`mavio/session_limit`). `sessionId` is
  recorded on audit events and traces. Admin API: `GET /admin/sessions`,
  `GET /admin/sessions/:id`, `DELETE /admin/sessions/:id` (force-terminates
  the SSE stream).
- **Sessions across replicas (ADR-027, partial).** Session metadata lives in
  Redis (`mavio:sess:streamable:{id}`, 25 h TTL), so any replica can serve
  any session without sticky load balancing. Push notifications for a
  session whose stream is on another replica are delivered over Redis
  pub/sub (`mavio:push:{sessionId}`). SSE streams stay node-local.

### Added — Tool discovery and safety (ADR-029, items 1–4 of 8)
- **Result size cap.** Tool results are cut at `router.maxResultChars`
  (default 60,000) with a notice telling the agent to narrow the request.
  The cut is deliberately mid-structure so a partial JSON result never
  parses as complete. Counter `mavio_result_truncated_total{server}`; audit
  records `resultChars` and `truncated`.
- **Side-effect labels.** Every tool resolves to `read`, `write` or
  `destructive` and `tools/list` publishes matching MCP annotations
  (`readOnlyHint`, `destructiveHint`). Precedence: server
  `metadata.toolEffects` override, upstream MCP annotations, importer
  metadata (HTTP GET/HEAD/OPTIONS, SQL, GraphQL query are `read`), then
  `destructive`. Audit records `effect` on every `tool.invoke`. `import-mcp`
  now keeps upstream annotations.
- **Tool search.** Ranked, typo-tolerant search over the capability cache:
  words in any order, stemming, synonyms (ticket→issue, open→create),
  `pull request`→`pr`, prefix matches, name weighted over server over
  description. No new dependency.
- **Discovery meta-tools** via `tools/call`: `mavio_list_servers`
  (health, per-principal `connected`), `mavio_search_tools`,
  `mavio_get_tool_schema`. Results are filtered by RBAC and approval status;
  a forbidden tool reports the same `TOOL_NOT_FOUND` as a missing one. Not
  yet listed in `tools/list` (ADR-029 item 7).
- ADR-029 Meta-tool surface (Proposed).

### Added — Inspector, traces, local auth, UI
- **Trace Inspector (ADR-020).** `invocation_traces` table; traces captured
  on every error and, opt-in via `metadata.trace.enabled`, on success.
  Bodies capped at 64 KiB and redacted. `GET /api/traces`,
  `GET /api/traces/:id`, `POST /api/traces/:id/replay` (replays through the
  normal router and RBAC path). Web: per-server trace timeline and 4-hop
  trace detail.
- **`@mavio/inspector`.** `GET /api/inspector/:id` describes a server
  (transport, `serverInfo`, snapshot version, resources, prompts); the server
  detail page uses it.
- **OIDC ingress JWT verification.** The stub is replaced with `jose`
  `jwtVerify` plus issuer discovery, with a per-issuer JWKS cache (1 h).
- **Local username/password login** for deployments without OIDC.
  `local_users` table (scrypt hashes), `POST /auth/local/login`, admin user
  CRUD under `/api/auth/local/users`. The login page shows the local form
  when at least one local user exists.
- **Web UI redesign.** Card-based server list with status badges, sticky
  nav, panel layout for the playground, centered login.

### Changed
- Tool results longer than 60,000 characters are now truncated. Raise
  `router.maxResultChars` if a client depends on full large payloads.
- Tools with no annotation and no read signal are advertised with
  `destructiveHint: true`. Clients that confirm destructive calls will now
  prompt for them. Set `metadata.toolEffects` on the server to relabel.
- `StreamableHttpSessionRegistry.has()` and `create()` are async (internal API).

### Fixed
- `@mavio/registry` failed to typecheck under `noUncheckedIndexedAccess`,
  which also broke the server build's `LocalUserRepository` import. Stored
  password hashes are now parsed with explicit guards.

### Security
- Dependency advisories patched: `vitest` 3.2.6 (UI server file read/exec),
  `kysely` 0.28.17 (SQL / JSON-path injection), `next` 15.5.24 (image
  optimizer RCE), `undici` 6.28.1, plus overrides for `@xmldom/xmldom`,
  `fast-uri`, `multer`, `postcss`, `vite`. Deferred: `@opentelemetry/sdk-node`
  (major API change) and `sharp` 0.35 (pinned by `next`).

### Upgrade notes
- Run migrations (`pnpm --filter @mavio/registry migrate`): new tables
  `invocation_traces` and `local_users`. Both use `CREATE TABLE IF NOT EXISTS`.
- One more Redis connection per node (`REDIS_PUSH_SUB`, pattern subscription).
- Re-import MCP servers to pick up upstream tool annotations.

### Known issues
- ADR-027: a push notification published while no replica holds the
  session's stream is lost; replay across replicas needs a shared
  `EventStore`. Lease-based reaping and `ownerNode` pinning are not done.
- `mavio_stream_replay_total` and `mavio_stream_replay_gap_total` use a
  `session` label, which conflicts with the ADR-025 cardinality rule.
- `POST /auth/local/login` answers faster for unknown usernames than for
  wrong passwords, which allows username enumeration by timing.

## [1.3.1] — 2026-10-04

### Docs — Streamable HTTP follow-up roadmap (all Proposed)
- **ADR-024** Resumable streams: per-stream SSE event IDs, `EventStore`
  (memory / Redis), `Last-Event-ID` replay with explicit `mavio/replay_gap`.
- **ADR-025** Session as operational unit: `SessionRecord`, optional
  per-session limits, loop guard, `sessionId` threaded into audit + trace.
- **ADR-026** Transport bridge: stdio / SSE upstreams exposed as Streamable
  HTTP, stdio process lifecycle, `mavio bridge` CLI.
- **ADR-027** Session continuity across replicas: shared `SessionStore`,
  node-local streams, no sticky load balancing required.
- **ADR-028** Resource subscription fan-out: gateway-owned deduped
  subscriptions on the ADR-022 bus, polling shim for non-MCP upstreams.
- ADR index now lists ADR-023 through ADR-028.

### Security — P0 hardening on the approval workflow
- **Deferred upstream probe.** Import submit endpoints no longer connect to
  the upstream. `loadOpenApi` HTTP fetch, `importPostgres` DB connect,
  `importGraphql` introspection, and `importMcp` stdio spawn / capability
  negotiation now run ONLY when an admin approves. Closes the "malicious
  submitter runs upstream code before any review" hole.
  **Breaking:** submit response shape is now `{ ok, approvalStatus,
  snapshotDeferred }` (was `{ ok, toolCount, ... }`).
- **CSRF Origin/Referer guard.** New middleware (`csrf.middleware.ts`)
  requires session-cookie POST/PUT/PATCH/DELETE requests to present an
  Origin (or Referer) header matching `MAVIO_TRUSTED_ORIGINS`. Bearer-token
  requests are exempt. Dev default: allow localhost.
- **`POST /api/servers` guard tightened to `server:admin`** (was
  `server:write`). Prevents `developer` role from using the admin infra
  path to auto-approve a server and bypass the moderation queue.

### Added — Import approval workflow (ADR-021)
- All four import endpoints (`/api/imports/{openapi,sql,graphql,mcp}`) now require
  `server:import.submit` (was `server:write`) and land the server row with
  `approval_status='pending'`.
- New admin endpoints: `GET /api/imports/pending`, `POST /api/imports/:id/approve`,
  `POST /api/imports/:id/reject` — all require `server:approve`.
- `Registry.register()` accepts `submittedBy` and `autoApprove`; `Registry.approve()`
  and `Registry.reject()` new. `Registry.list()` defaults to `approvalStatus='approved'`.
- Router (`router.service.ts`) refuses dispatch to non-approved servers with JSON-RPC
  `-32002`. `tools/list` no longer surfaces pending/rejected servers.
- New RBAC actions `server:import.submit` (developer + admin) and `server:approve` (admin).
- Migration: added `approval_status`, `submitted_by`, `approved_by`, `approved_at`,
  `rejection_reason` columns + index on `approval_status`.
- Audit log entries: `server.import.submit`, `server.approve`, `server.reject`.
- Web console: new `/imports/pending` admin page, "Pending" nav link, status badge on
  server list, submit redirects to pending queue with banner.
- Web: Next.js middleware guards every non-`/login` route — missing `mavio_sid` cookie
  redirects to `/login?return_to=<path>`.
- Direct `POST /api/servers` (admin infra path) uses `autoApprove: true` so provisioning
  scripts / GitOps flows are unaffected.


## [1.2.0] — 2026-08-05

Phase 5.2 + 5.3 complete. Vault becomes pluggable (Vault Transit shipped, KMS plugins ready for the marketplace), key rotation runs from the admin API + hot-reloads across replicas, PKCE state moves to Redis (multi-node consent flows), and a background sweep drives ADR-019's retire gate on a schedule.

### Added — Pluggable KEK backend + Vault Transit (Phase 5 sub-step 5.2a)
- New `KeyWrapper` interface (`packages/upstream-auth/src/key-wrapper.ts`) — `primaryKeyId()`, `wrap(dek)`, `unwrap(keyId, wrappedDek)`, `listKeyIds()`. Async signature so remote KMS backends conform to the same shape as local AES.
- `LocalKeyWrapper` — AES-256-GCM against a KEK held by `EnvKekProvider` (default, unchanged behavior).
- `VaultTransitKeyWrapper` — HashiCorp Vault Transit backend over HTTP (`undici`). Keys never leave Vault; wrap/unwrap round-trip. `key_id` column format `vault-transit:<keyName>:v<version>` so ADR-019 per-key row counting still works. 3s AbortController timeout per call.
- `Vault` accepts either a `KekProvider` (auto-wrapped in `LocalKeyWrapper` — back-compat) or a full `KeyWrapper`. `encrypt`/`decrypt`/`rewrap` now async; `PrincipalUpstreamCredentialsRepository` awaits them.
- Server switch: `MAVIO_VAULT_KEK=vault-transit` (+ `_ENDPOINT`, `_TOKEN`, `_KEY`, optional `_MOUNT`, `_NAMESPACE`) selects the remote backend. Default is the env keyring.
- Vitest: 9 new key-wrapper tests (Local + Vault Transit wire format + error paths + listKeyIds).

### Added — Hot-reload keyring via Redis pub/sub (Phase 5 sub-step 5.2b)
- Admin mutations publish to Redis channel `mavio:vault:keyring:reload`. `UpstreamAuthModule` subscribes on the shared `REDIS_SUB` connection and clears the process-local `EnvKekProvider` singleton so replicas re-hydrate on next Vault operation.
- `CacheModule` now exports `REDIS_SUB` so other modules can share the subscriber connection.

### Added — Admin vault endpoints (Phase 5 sub-step 5.2c)
- `VaultAdminController` mounted at `/api/admin/vault`, all `workspace:admin`-guarded:
  - `GET  /status` — `primaryKeyId` + `{ keyId, rowCount }` per known key + `totalRows`.
  - `POST /rotate  { keyId, material(base64) }` — prepends a new primary. Rejects duplicate ids and non-32-byte material.
  - `POST /retire  { keyId, force? }` — refuses when any row still references the key unless `force:true`. Retire never touches the primary.
- Audit events: `vault.key.rotate` and `vault.key.retire` fire on both paths with `remainingRows` and `forced` in metadata.

### Added — Redis-backed PKCE state store (Phase 5 sub-step 5.3a)
- `RedisPkceStateStore` (`packages/upstream-auth/src/providers/redis-pkce-store.ts`) — thin `PkceStateStore` implementation. Auto-expires state after 10 min via Redis `EX`; `take()` reads then deletes. Multi-node consent flows now survive replica boundaries — an authorize URL issued by replica A can complete on replica B.
- Server wires `RedisPkceStateStore` into `SlackUserProvider` at boot; in-memory store retained as the class-level default for library consumers.
- Vitest: 5 tests (TTL derivation, take-then-delete, unknown-state null path, prefix threading, sub-second TTL clamp).

### Added — Background rewrap sweep (Phase 5 sub-step 5.3b)
- `PrincipalUpstreamCredentialsRepository.rewrapStale(limit)` — scans rows where `key_id != wrapper.primaryKeyId`, oldest-first, re-encrypts each under the current primary. Rows whose KEK has been retired are skipped (decrypt fails silently — surfaced via `mavio_vault_decrypt_fail_total`).
- `VaultRewrapService` — env-gated NestJS service that runs the sweep on an interval. `MAVIO_VAULT_REWRAP_ENABLED=1` + optional `MAVIO_VAULT_REWRAP_INTERVAL_MS` (default 1h) + `MAVIO_VAULT_REWRAP_BATCH` (default 100). Fires a first sweep 5s after boot to catch any rows accumulated since last run.
- Feeds the ADR-019 retire gate: `POST /api/admin/vault/retire` refuses non-empty keys, so operators watch `mavio_vault_rows_by_key{key_id=X}` drop toward zero and retire when safe.

## [1.1.0] — 2026-08-05

Phase 5.1 complete. Per-principal upstream OAuth vault + injection middleware — Mavio can now call Slack as Alice, Notion as Alice, and Keycloak-fronted / KrakenD-fronted backends as Alice, all from one MCP endpoint on one Mavio session. All env-gated — existing v1.0 deployments upgrade with zero behavior change until the relevant `MAVIO_*` variables are set.

### Added — Prometheus metrics + docs + admin surface (Phase 5 sub-steps 5.1h + 5.1i)
- New Prom counters: `mavio_upstream_token_refresh_total{provider,outcome=minted|refreshed|failed}`, `mavio_upstream_token_denied_total{provider,reason=no_principal|unknown_provider|no_credential|mint_failed|refresh_failed}`, `mavio_vault_decrypt_fail_total{reason}` — wired into `UpstreamTokenService.resolveForDispatch`.
- New admin endpoints under `/api/rbac/principals/:id/upstream-tokens` (all `workspace:admin`-guarded): `GET` metadata-only list, `DELETE :providerId` best-effort remote revoke + local delete, `POST :providerId/reconsent` clears + returns fresh consentUrl.
- New CLI: `mavio upstream list|revoke|reconsent`.
- New docs: [docs/UPSTREAM_AUTH.md](docs/UPSTREAM_AUTH.md) — concepts, env-var setup, user flows for both Slack (per-user xoxp) and Keycloak (RFC 8693 token-exchange with zero interactive consent), admin ops, key rotation runbook, metrics + audit reference, threat model summary, deferred-work list.

### Added — Consent controller + subject-token resolver (Phase 5 sub-step 5.1g)
- `UpstreamAuthController` on `GET /auth/upstream/:providerId/login` + `GET /auth/upstream/:providerId/callback`:
  - Login endpoint requires a live Mavio session cookie (401 if missing) — you must be logged into Mavio before authorizing an upstream app.
  - State is prefixed with the principal id + timestamp so the callback (unauthenticated per OAuth spec) can bind the exchanged credential to the right user. State stored in the Redis-backed `SessionStore` under `mavio:oidc:state:` (reuses existing infra) with a 10-minute TTL.
  - Non-interactive providers (token-exchange) skip the redirect — the login endpoint calls `provider.mint()` directly and returns to `return_to`.
  - Callback exchanges the code + persists the credential in the vault, then 302s back to `return_to`. Audit events `upstream.token.issue` fire on both success and failure.
- Subject-token resolver rewired in `upstream-auth.module.ts` to read from the vault under a synthetic provider id (`MAVIO_TOKENX_SUBJECT_PROVIDER_ID`, default `mavio-session`). Token-exchange providers now get real subject tokens without needing an extra Mavio-side plumbing hook.
- `LoginController.callback` persists the IdP `access_token` / `refresh_token` / `expires_at` from the OIDC token set into the vault under the `mavio-session` provider id. Any subsequent RFC 8693 mint on this principal exchanges that stored subject token for a downstream audience-restricted token — this is what makes Keycloak SSO and KrakenD JWT-forward "just work" once a user has logged into Mavio.
- Module wiring cleanup: `PrincipalUpstreamCredentialsRepository` is now its own DI-injectable provider (`UPSTREAM_CREDS_REPO`) so both `UpstreamTokenService` and the new controller share one repo — one vault instance, one KEK.

### Added — Per-principal upstream OAuth vault + injection (Phase 5 sub-steps 5.1a–5.1f, ADR-018 + ADR-019)
- New pkg `@mavio/upstream-auth` — envelope-encrypted Postgres vault keyed by `(principal_id, provider_id)`. AES-256-GCM per row, DEK wrapped by KEK selected from an ordered keyring (`MAVIO_VAULT_KEYRING="v3:<b64>,v2:<b64>,...`). Vault supports lazy rewrap under the current primary key on next touch.
- Three built-in `UpstreamCredentialProvider` implementations:
  - `Oauth2PkceProvider` — generic RFC 7636 auth-code + PKCE flow with in-memory state store (PkceStateStore pluggable for multi-node).
  - `SlackUserProvider` — Slack OAuth v2 `user_scope` flow (`xoxp-…` user tokens). Parses `authed_user.access_token` from response; falls back to top-level bot-only shape. Injects `SLACK_BOT_TOKEN=<xoxp>` on stdio env — the community `@modelcontextprotocol/server-slack` reads that variable and Slack Web API accepts user tokens where bot tokens work.
  - `TokenExchangeProvider` — RFC 8693 token-exchange for Keycloak SSO + KrakenD-style audience-restricted downstream tokens. No browser round-trip; `mint()` produces a downstream token from the caller's existing Mavio session's subject token.
- `UpstreamTokenService` in `apps/server/src/upstream-auth.module.ts` — hooked into `RouterService.callTool` **before** the circuit breaker. Looks up the credential for `(principal.id, descriptor.metadata.upstreamOAuthProvider)`, refreshes when within 60s of expiry (or re-mints for token-exchange providers), and injects env/header into a cloned `ServerDescriptor` (never mutates the cached one).
- Missing credential → JSON-RPC error `-32020` `upstream consent required` with `data.providerId` + `data.consentUrl` so the web console can redirect the user through the provider's OAuth flow. Non-interactive providers (`TokenExchangeProvider`) mint automatically without ever surfacing `-32020`.
- Migration adds `principal_upstream_credentials` table with envelope columns (`key_id, wrapped_dek, iv, auth_tag, ciphertext`), scopes, expiry, issuer + subject metadata, unique on `(principal_id, provider_id)`. Includes indexes on `expires_at` and `key_id` for the ADR-019 retire gate.
- Vitest coverage across the new work: 13 vault + keyring tests, 9 PKCE tests, 6 Slack tests, 8 token-exchange tests, 5 `applyInjection` tests — 41 new tests total, all green.
- Two ADRs landed: `ADR-018` (Proposed) — per-principal upstream OAuth vault + injection middleware. `ADR-019` (Proposed) — envelope-encryption keyring with downtime-free rotation, KMS-optional. Both under `docs/architecture/adr/`.

## [1.0.0] — 2026-08-05

Phase 4 (Scale & Polish) complete. This is the v1.0 GA — end of the architecture-doc scope. Rolls up: WebSocket transport (client + `/mcp/ws` gateway), external registry sources (etcd + Consul with Postgres mirror sync), OPA + Cedar policy engines, SAML + mTLS via trusted-proxy header resolver + native mTLS peer-cert resolver, region-namespaced capability cache + router region filter, and a signed plugin marketplace client + admin API.

All Phase 4 sub-steps are env-gated so existing deployments upgrade with zero behavior change — features light up only when their env flag / URL is set.

Test totals across new suites: 5 (external registry) + 6 (rbac-opa) + 9 (federated-auth) + 4 (cache regional) + 9 (marketplace) — 33 new tests, all green alongside the existing 5 audit tests.

### Added — Public plugin marketplace (Phase 4 sub-step 4f)
- New pkg `@mavio/marketplace` with `MarketplaceClient`:
  - `fetchIndex(force?)` — GETs configured index URL (60s in-memory cache) returning `{version, generatedAt, plugins:[{name, version, tarballUrl, sha256, signature?, ...}]}`.
  - `search(q)` — substring match on name / description / keywords.
  - `get(name)` / `download(entry)` — pulls tarball via `undici`, hashes bytes with SHA-256, throws `MARKETPLACE_INTEGRITY` on mismatch. Optional Ed25519 signature verified via `crypto.verify("ed25519", ...)` against a configured PEM public key.
- `MarketplaceController` on `@mavio/server`: `GET /api/marketplace?q=` + `GET /api/marketplace/get?name=` guarded by `plugin:install`. Enabled via `MAVIO_MARKETPLACE_URL` + optional `MAVIO_MARKETPLACE_PUBKEY_PEM`. Returns `{enabled:false, results:[]}` when disabled — so the web console can render a placeholder without erroring.
- Vitest coverage: 9 tests (index caching, search-by-name/desc/keyword, 5xx failure, download sha match/mismatch, Ed25519 verify success/failure, missing-key rejection).

### Added — Multi-region router + regional caches (Phase 4 sub-step 4e)
- `CapabilityCache` constructor now accepts `{ region }`. Keys become `mavio:cap:<region>:<serverId>` + `mavio:servers:<region>:list`. Legacy `new CapabilityCache(redis, ttlNumber)` still works (region defaults to `"default"`).
- `cache.module` reads `MAVIO_REGION` env, exposes it via new `REGION` DI token, wires into `CapabilityCache`.
- `RouterService.loadServers` now filters through `filterByRegion` — a server with `metadata.region` different from `MAVIO_REGION` is dropped. Region-untagged servers remain globally routable so mixed deployments keep working.
- Two regions can safely share the same Redis; keys never collide.
- Vitest coverage: 4 tests (default prefix, region-scoped keys, cross-region isolation, legacy numeric ttl arg).

### Added — SAML + mTLS auth providers (Phase 4 sub-step 4d)
- `federated-auth.ts`: two resolvers layered ahead of the existing session/bearer chain in `resolvePrincipalFromRequest`:
  - `trustedHeaderPrincipal(req)` — reads `X-Auth-Subject / -Type / -Workspace / -Scopes` when `MAVIO_TRUSTED_PROXY_ENABLED=1`. Enterprise deployments front the server with a reverse proxy (Envoy, oauth2-proxy, Pomerium) that terminates SAML SSO / mTLS and forwards a verified subject; this is the industry-standard zero-trust pattern.
  - `mtlsPrincipal(req)` — reads `req.socket.getPeerCertificate()` when `MAVIO_MTLS_ENABLED=1`. Requires the Node HTTPS server to be started with `requestCert: true`. Only accepts sockets where `socket.authorized === true`; produces `id: "cn:<CN>"`, `type: service`.
- Vitest coverage: 9 tests (flag off/on, defaults, unknown type coercion, unauthorized peer rejection, CN missing).

### Added — OPA/Cedar RBAC adapter (Phase 4 sub-step 4c)
- New pkg `@mavio/rbac-opa`. Three engines share one HTTP path:
  - `RemoteHttpPolicyEngine` — generic base. Sends `{input:{principal, action, resource}}` and parses `{result:{allow,reason}}` / `{allow,reason}` / bare boolean shapes. Fail-closed on error/timeout/unknown shape.
  - `OpaPolicyEngine` — thin subclass targeting an OPA server, typically `http://opa:8181/v1/data/mavio/authz/allow`.
  - `CedarSidecarPolicyEngine` — wraps payload in Cedar entity refs (`Mavio::User::"..."`, `Mavio::Action::"..."`).
- `rbac.module` factory reads `MAVIO_RBAC_ENGINE=builtin|opa|cedar` (+ `_URL`, `_TOKEN`). Falls back to builtin engine when kind is unknown or URL missing; logs the choice at boot.
- 2s default request timeout via `AbortController`, so a stalled policy service can't wedge the request path.
- Vitest coverage: 6 tests (OPA allow, flat deny, 5xx fail-closed, unknown shape fail-closed, Cedar payload envelope, timeout fail-closed).

### Added — External registry sources (Phase 4 sub-step 4b)
- New pkg `@mavio/registry-external` with `ExternalRegistrySource` interface + `createRegistrySource({kind})` factory.
- `EtcdSource` — talks to etcd v3 gRPC-JSON gateway (`POST /v3/kv/range`) with base64 prefix + range_end. Optional bearer token.
- `ConsulSource` — talks to Consul HTTP KV (`GET /v1/kv/<prefix>?recurse`) with optional ACL token + datacenter. Returns `[]` on 404.
- Both are stateless HTTP over `undici` — no additional client deps.
- `ExternalRegistrySync` module on `@mavio/server` polls the configured source on an interval (default 30s), fingerprint-diffs each `ServerDescriptor`, upserts into Postgres `Registry` and publishes `{kind:"servers"}` on `InvalidationBus` when anything changes. Env-gated:
  - `MAVIO_EXTERNAL_REGISTRY=etcd|consul`
  - `MAVIO_EXTERNAL_REGISTRY_ENDPOINT` (required)
  - `MAVIO_EXTERNAL_REGISTRY_PREFIX` / `_TOKEN` / `_DC` / `_INTERVAL_MS` (optional)
- Postgres remains source of truth for RBAC/snapshots/audit; external KV feeds service discovery only.
- Vitest coverage: 5 tests using `undici.MockAgent` (etcd range decode, 5xx error, malformed skip; Consul 404 → `[]`, recursive KV decode with null values filtered).

### Added — WebSocket transport (Phase 4 sub-step 4a)
- `WsTransportDescriptor` in `@mavio/core` (`type:"ws"`, url, headers, auth, optional subprotocol). Added `"ws"` to the `TransportKind` union already reserved.
- `@mavio/transport` new `WsTransport`/`WsSession` upstream client (uses `ws` pkg). Frames correlated by `id`; notifications fire-and-forget. Reuses `bearerHeaderFromAuth` for auth headers. Registered in `TransportManager`.
- Downstream `ws.gateway.ts` on `@mavio/server`: attaches `WebSocketServer({ noServer:true })` to Nest's HTTP server on `/mcp/ws`. Per-socket principal via `resolvePrincipalFromRequest` (upgrade headers). Each incoming JSON-RPC frame dispatched through `RouterService.handle`; response written back on same socket. 15s ping keep-alive.
- `main.ts` grabs `RouterService` + `RBAC_REPO` from Nest and calls `attachWsGateway` after `app.listen`.

## [0.2.0] — 2026-08-04

Phase 2 (Enterprise) + Phase 3 (Extensibility & Ops) complete. Rolls up: OIDC + Redis session, web login UI, RBAC 4-scope engine, SSE transport (with per-call fanout), Inspector schema explorer, playground replay/export, audit logs, test suite (29 tests) — plus Phase 3 Plugin Manager/SDK, GraphQL polish, MCP-mirror importer, circuit breaker + per-server rate limit, Prometheus metrics, OpenTelemetry tracing, Helm chart + K8s manifests + Dockerfile.

### Added — Test suite (Phase 2)
- Vitest added to root + `@mavio/core`, `@mavio/rbac`, `@mavio/registry`, `@mavio/server`.
- Coverage: `CircuitBreaker` state machine (5 tests), `bearerHeaderFromAuth` + `resolveSecretRef` (7), `BuiltinRbacEngine` allow/deny/scope/wildcard/inheritance (7), `diffCapabilities` added/removed/changed/unchanged (5), `clientIp` header/ip/socket fallbacks (5). 29 tests, `pnpm test` runs all via turbo.

### Added — Audit logs (Phase 2)
- `audit_logs` table (`id uuid`, `at`, `actor_id`, `actor_type`, `action`, `resource jsonb`, `outcome`, `metadata jsonb`, `ip`) + indexes on `at`, `actor_id`, `action`. Migration in `packages/registry/src/migrate.ts`.
- `AuditRepository` (`@mavio/registry`): `record()` + `list({ actorId, action, outcome, since, limit })` — hard cap 500.
- `AuditModule` (Global) + `AuditService` — fire-and-forget writes (`.log()`), `clientIp()` helper extracting `x-forwarded-for` / `req.ip`.
- Hooks wired: `LoginController.callback` (`auth.login`, includes `created` flag + email), `LoginController.logout` (`auth.logout`), `RbacGuard` (`rbac.deny` with `required` action + `reason`), `RouterService.callTool` (`tool.invoke` in finally, `outcome`/`durationMs`).
- `GET /api/audit?actor=&action=&outcome=&since=&limit=` guarded by new `Actions.AuditRead` (added to `admin` builtin role).

### Added — Playground replay + export (Phase 2)
- `POST /api/playground/runs/:id/replay` — fetches original run, re-invokes tool with stored args, records new run, returns `{ runId, latencyMs, response, replayedFrom }`. Guarded by `tool:invoke`.
- `GET /api/playground/runs/export?server=&format=json|ndjson&limit=` — attachment download; NDJSON streams line-per-run, JSON returns pretty-printed array. Limit capped at 1000.

### Added — SSE per-call response fanout (Phase 2)
- `SseSessionRegistry` — per-connection `sid → Response` map; `send(sid, frame)` writes `event: message` SSE frame.
- `GET /mcp/sse` now allocates a `sid` and emits `event: endpoint\ndata: /mcp?sid=<sid>` so classic MCP clients POST correlated frames back to the same stream.
- `POST /mcp?sid=<sid>` — when sid matches a live SSE session, response frame is delivered over SSE and HTTP responds `202`; otherwise HTTP-JSON behavior unchanged.

### Added — Deployment story (Phase 3 sub-step 3g)
- `deploy/helm/mavio-mcp/` full Helm chart: Deployment / Service / Ingress / ConfigMap / Secret / ServiceAccount / ServiceMonitor. Prometheus scrape annotations by default; ServiceMonitor opt-in. Locked-down PodSecurityContext (non-root, read-only rootfs, drop-ALL caps).
- `deploy/k8s/` raw manifest reference for Helm-less installs (+ README).
- `deploy/docker/Dockerfile` multi-stage build (`pnpm -r build` → `pnpm deploy --prod`) producing a slim server-only runtime image.

### Added — OpenTelemetry tracing (Phase 3 sub-step 3f)
- `@mavio/observability` bootstrap: NodeSDK + BatchSpanProcessor + OTLP HTTP exporter, gated on `OTEL_EXPORTER_OTLP_ENDPOINT` (or console exporter via `MAVIO_OTEL_DEBUG=1`). No-op when neither set.
- `withSpan()` helper (auto OK/ERROR status + exception record) + `injectTraceHeaders()` for outbound W3C traceparent propagation.
- `main.ts` bootstraps SDK before Nest; graceful `SIGTERM`/`SIGINT` shutdown flushes spans.
- `RouterService.callTool` wraps dispatch in a `SERVER`-kind span with `mavio.server.id / tool.name / transport.kind / principal.id` attributes.
- OpenAPI + GraphQL dispatchers inject traceparent on upstream HTTP calls.

### Added — Prometheus metrics (Phase 3 sub-step 3e)
- `@mavio/observability` new pkg: `MavioMetrics` (prom-client Registry + `collectDefaultMetrics`).
- Series: `mavio_router_requests_total{server,tool,outcome}`, `mavio_router_request_duration_seconds` (histogram), `mavio_breaker_state{server}` (0/1/2), `mavio_rate_limit_denied_total{server,scope}`, `mavio_upstream_errors_total{server,kind}`, `mavio_importer_runs_total{kind,outcome}`.
- `GET /metrics` controller (Prom text exposition; `Cache-Control: no-store`).
- `RouterService.callTool` labels every call by outcome (`ok|error|circuit_open`) and updates breaker gauge from `snapshot()` in `finally`.
- `ImportsController.trackImport(kind, fn)` wraps each importer path.

### Added — MCP-mirror importer + resilience layer (Phase 3 sub-steps 3c + 3d)
- **MCP-mirror importer** (`@mavio/import-mcp`): open transport (stdio/http/sse), send `initialize` + `tools/list`, snapshot tools and register as Mavio server. `POST /api/imports/mcp` guarded by `server:write`. CLI `mavio import mcp --id X --stdio|--http|--sse ... [--auth secret://ENV]`.
- **Native MCP dispatch fix**: `dispatchNativeMcp` was omitting `params.name` — real MCP backends 400'd on `tools/call`. RouterService now threads `toolName` through `dispatchByKind`.
- **Circuit breaker** (`@mavio/core CircuitBreaker`): per-server closed/open/half_open state machine. RouterService wraps every `dispatchByKind` call keyed by serverId. Open state returns JSON-RPC error `-32010` with retry-at instead of hammering the backend. Config: `router.circuitBreaker.{failureThreshold=5, resetMs=30000, halfOpenMaxCalls=1}`.
- **Per-server rate limit**: Redis-backed `RateLimiter` on router-level; keyed by `serverId+principal.id`, driven by `descriptor.metadata.rateLimitRpm` (60s bucket, RPM). JSON-RPC error `-32011` when exceeded. Router-global HTTP interceptor unchanged.
- **Centralized broker auth** (`bearerHeaderFromAuth` in `@mavio/core`): dedups `secret://X → env X` logic previously triplicated across http/sse/graphql. Same wire behavior, one source.

### Added — GraphQL importer polish (Phase 3 sub-step 3b)
- Introspection query pulls `inputFields`, `enumValues`, deprecation flags; `TypeRef` fragment expands `ofType` up to 5 levels.
- JSON schema mapping fixed: `LIST` → `{ type: array, items: <inner> }`; `Int` → `integer`; `INPUT_OBJECT` expanded recursively (cycle-guarded, depth 3); `ENUM` → `{ type: string, enum: [...] }`.
- Meta shape carries per-arg `gqlType` (from schema, not from arg value at dispatch) — Int/Float/Boolean args no longer stringified when building GraphQL variables.
- Auto scalar+enum leaf selection for object return types, configurable depth (default 2, max 4), cycle-guarded. Skips fields requiring args to avoid invalid queries.
- `dispatchGraphql` filters out undefined args before building variable definitions.
- `importGraphql({ selectionDepth })` opt-in.
- `router.service.ts` meta shape updated to match.

### Added — Plugin Manager + `@mavio/sdk` v1 (Phase 3 sub-step 3a)
- **`@mavio/sdk`** new pkg: `PluginManifest`, `PluginContext`, `Importer` / `TransportAdapter` / `Middleware` / `AuthProvider` interfaces, `MAVIO_API_VERSION="1.0.0"` constant. Public surface for plugin authors.
- **`@mavio/plugin`** new pkg: `PluginManager` with local `node_modules/@mavio-plugin/*` discovery, semver gate on `manifest.mavioApi` vs host `MAVIO_API_VERSION`, `loadAll` / `enable` / `disable` / `list`. In-memory registries for importers/transports/middleware/auth. `PluginStateStore` interface + `InMemoryStateStore` default.
- **DB**: `plugins` table (name PK, version, enabled, package_dir, timestamps) + `PluginRepository` (`list`, `upsert`, `setEnabled`). Wired into migrate.ts.
- **Server**: `PluginModule` (Global) bootstraps manager, discovers on startup, persists via DB-backed `PluginStateStore`. `PluginsController` — `GET /api/plugins`, `POST /api/plugins/:name/enable|disable`, guarded by `plugin:install` RBAC action.
- **CLI**: `mavio plugin list|enable|disable` hits admin API.
- Pre-existing build blockers fixed in passing: `MavioError.cause override`, `@mavio/cache` ioredis named import, `@mavio/server` missing `kysely`/`@types/pg` deps, `RouterService` method cast.
- **Deferred (TODO)**: VM2/worker sandbox isolation, remote install + Sigstore verify, UI extension surface, middleware hook wiring in `RouterService`.

### Added — Inspector schema explorer (Phase 2)
- `SchemaTree` component (apps/web/src/components/schema-tree.tsx) — renders JSON Schema properties as a tree with type, required marker, format, enum, description, and nested object/array.
- `ToolExplorer` (client component) — search filter by tool name/description + raw JSON toggle. Auto-expands schemas when filtered ≤ 5.
- `/servers/:id` page now embeds `ToolExplorer`; snapshot diff remains at `/servers/:id/history` — Phase 2 "full Inspector" complete.

### Added — SSE transport (Phase 2)
- **Upstream**: `sse` `TransportDescriptor` kind in `@mavio/core`. `SseTransport` in `@mavio/transport` — classic MCP HTTP+SSE client: GET `text/event-stream`, awaits `event: endpoint`, POSTs frames to endpoint, correlates responses by frame.id. `TransportManager` registers it.
- **Downstream**: `GET /mcp/sse` (SseController) — emits `event: endpoint` = `/mcp`, then pushes `notifications/tools/list_changed` frames whenever `InvalidationBus` fires. Keep-alive every 15s. Unsubscribe on client disconnect.
- Per-call streaming responses (correlated by frame.id on same SSE stream) TODO — needs response fanout in `RouterService`.

### Added — OIDC default role auto-assign (Phase 2 sub-step 2c)
- `RbacRepository.ensurePrincipal({...})` — insert-if-new via `ON CONFLICT DO NOTHING`, returns `{ created, principal }`.
- `LoginController.callback` uses `ensurePrincipal`; when `created && MAVIO_OIDC_DEFAULT_ROLE` set, assigns that role at workspace scope. First-login users no longer land role-less. Assign failure is warned, not fatal.

### Added — Web login UI + auth-aware nav (Phase 2)
- `/login` page (apps/web/src/app/login/page.tsx) — server-fetches enabled providers and renders one link per provider (`${API_URL}${loginUrl}?return_to=…`).
- `Nav` converted to client component — calls `GET /auth/me` on mount, shows displayName + Sign out button when session present, Sign in link otherwise.
- `lib/api.ts` adds `listAuthProviders`, `fetchMe`, `logout` (all use `credentials: "include"` for session cookie).

### Added — OIDC login + Redis session (Phase 2 sub-step 2b)
- Dependency: `openid-client@^5.7`, `cookie@^0.6`, `@types/cookie`.
- `SessionStore` (apps/server/src/session.store.ts) — Redis-backed sessions (`mavio:sess:<sid>`) + short-lived OIDC state store (`mavio:oidc:state:<state>`, TTL 10 min). `MAVIO_SESSION_TTL_SECONDS` env, default 86400 (1 day).
- `OidcClientCache` — lazy `Issuer.discover` per provider, client cached 1h in memory; client secret resolved from env `client_secret_ref` at each call (rotation-safe, no plaintext at rest).
- `LoginController`:
  - `GET /auth/:providerId/login?return_to=/some/path` — PKCE (S256) + `state` + `nonce`, redirect to authorize endpoint. `return_to` restricted to same-origin paths.
  - `GET /auth/:providerId/callback` — verifies state+nonce, exchanges code, idempotent-upsert principal `oidc:<providerId>:<sub>`, creates session, sets `mavio_sid` cookie (HttpOnly, SameSite=Lax, Secure in prod), redirects to `return_to`.
  - `POST /auth/logout` — clears session + cookie.
  - `GET /auth/me` — returns current session principal + claims.
- `resolvePrincipalFromRequest` now checks `mavio_sid` cookie (via injected `SessionStore`) BEFORE Bearer token. Applies to admin API (`ApiKeyGuard`). MCP endpoint `POST /mcp` deliberately does NOT accept session cookie — Bearer API key only.
- `SessionModule` wires `SessionStore`, `OidcClientCache`, TTL from env.

### Added — OIDC provider registry (Phase 2 sub-step 2a)
- New table `oidc_providers` (id, display_name, issuer_url, client_id, client_secret_ref, redirect_uri, scopes, enabled).
- `OidcProviderRepository` in `@mavio/registry` — list/get/upsert/delete.
- `AuthModule` + `AuthController` in server:
  - `GET /auth/providers` — public list of enabled providers (id, displayName, loginUrl only).
  - `GET|PUT|DELETE /api/auth/providers[/:id]` — admin CRUD (WorkspaceAdmin scope).
- Client secret stored as env-var reference (`client_secret_ref`), not plaintext.
- Login/callback + Redis session + `openid-client` integration land in sub-step 2b.

### Changed — RBAC wiring cleanup (Phase 2 start)
- Extracted shared `resolvePrincipalFromRequest` (apps/server/src/principal-resolver.ts); `ApiKeyGuard` and `RouterController` now use it — removed duplicated Bearer / admin-key / dev-mode logic.
- `RbacRepository.listAssignments(principalId?)` returns assignments with row `id`.
- `GET /api/rbac/assignments?principalId=...` (WorkspaceAdmin scope).
- Note: the 4-scope engine (workspace/project/server/tool), builtin roles, DB-backed assignments, and `RbacGuard` were already implemented earlier in this Unreleased cycle — earlier "stubbed to `*`" note superseded. `*` remains only as the admin/dev backdoor via `MAVIO_ADMIN_API_KEY` (or unset in dev mode).

### Added — SQL importer
- **`@mavio/import-sql`** — Postgres introspection via `information_schema`. Emits `select_<table>` (limit/offset/PK-equality filters) and `count_<table>` tools with `x-mavio-sql` dispatch metadata.
- New `TransportDescriptor` kind `sql` with `dsn`, `allowedTables`, `readOnly` (default true).
- `SqlDispatcher` — per-server pooled `pg.Pool`, `BEGIN READ ONLY` when read-only, identifier allowlist + strict quoting, hard row cap (500).
- `POST /api/imports/sql`, `mavio import sql --dsn --tables --read-only`.
- Web import form: SQL tab with DSN + allowlist + read-only toggle.

### Added — GraphQL importer
- **`@mavio/import-graphql`** — introspection over HTTP; emits `query_<field>` and `mutation_<field>` tools with argument JSON Schema and `x-mavio-graphql` dispatch metadata.
- New `TransportDescriptor` kind `graphql` with endpoint + optional bearer secretRef.
- `GraphqlDispatcher` — builds variable-typed GraphQL operation from tool call, forwards headers.
- `POST /api/imports/graphql`, `mavio import graphql --endpoint`.
- Web import form: GraphQL tab.

### Added — Inspector snapshot diff
- `Registry.listSnapshots(serverId)` + `getSnapshot(id)`.
- `diffCapabilities(a, b)` — added / removed / changed / unchanged by tool name + SHA-256 schema hash.
- `GET /api/servers/:id/snapshots`, `GET /api/servers/:id/snapshots/diff?a=&b=`.
- Web `/servers/:id/history` — pick two snapshots, three-column diff view.

### Added — Playground history
- Table `playground_runs` (principal, server, tool, args, response, latency, status, timestamp).
- `PlaygroundRepository` in `@mavio/registry`.
- `POST /api/playground/invoke` (records run), `GET /api/playground/runs`, `GET /api/playground/runs/:id`.
- Web `/playground/history` — list + detail with args + response viewer. Playground page now records every invocation.

### Added — Health probes
- `HealthProber` background loop (30s interval) — HEAD for HTTP, `__typename` query for GraphQL, `SELECT 1` for SQL. Updates `servers.status`.
- Publishes `mavio:invalidate` event so router replicas refresh their cached server list.
- Web server list: colored status dot per row.

### Added — RBAC
- **`@mavio/rbac`** — `PolicyEngine` interface, `BuiltinRbacEngine`, four-scope resource model (workspace · project · server · tool), 6 built-in roles (owner, admin, developer, operator, viewer, tool.invoker), explicit deny > allow precedence, role inheritance.
- Postgres tables: `principals`, `roles`, `role_assignments` with indexes; `roles` seeded from builtin definitions on boot.
- `ApiKeyGuard` recognises DB-issued keys (`mk_*`) via SHA-256 lookup; `MAVIO_ADMIN_API_KEY` env still works as root.
- `RbacGuard` + `@RequirePermission(action, resourceFn?)` decorator on all `/api/*` handlers.
- Router now enforces `tool:invoke` against the resolved principal on every `tools/call` (dev mode still open).
- Admin API: `POST/GET /api/rbac/principals`, `POST /api/rbac/principals/:id/keys` (returns the plaintext key once), `POST/DELETE /api/rbac/assignments`, `GET /api/rbac/roles`.
- CLI: `mavio rbac principals:create`, `keys:issue`, `assign`, `roles:list`.

## [0.1.0-mvp] — 2026-08-03

First runnable scaffold. Not production-ready. API surface may break before `0.1.0`.

### Added — Architecture & docs
- Full v1.0 architecture design document (`docs/architecture/mavio-mcp-architecture.md`) — 20 sections with Mermaid diagrams.
- 14 Architecture Decision Records (`docs/architecture/adr/`) — 10 Accepted, 4 Proposed (multi-tenancy, migrations, secret rotation, license).
- Review notes + non-functional targets (`docs/architecture/review-notes.md`).

### Added — Monorepo & tooling
- pnpm workspaces + Turborepo pipeline (`build`, `dev`, `lint`, `typecheck`, `test`, `clean`).
- Base `tsconfig` — ES2022, NodeNext, strict, `noUncheckedIndexedAccess`.
- Docker Compose — Postgres 16 + Redis 7 with healthchecks.
- GitHub Actions CI — typecheck + build + test against Postgres/Redis service containers.
- `.env.example` + `mavio.config.example.yaml`.

### Added — Core packages
- **`@mavio/core`** — `ServerDescriptor`, `TransportDescriptor`, `MCPFrame`, `Principal`, typed errors.
- **`@mavio/config`** — YAML loader with Zod schema validation + `${ENV_VAR}` interpolation + `saveConfig`.
- **`@mavio/transport`** — `Transport` interface, `TransportManager`, `StdioTransport` (line-delimited JSON), `HttpTransport` (undici).
- **`@mavio/registry`** — Postgres-backed via Kysely; `register`/`unregister`/`get`/`list`/`updateStatus`/`snapshotCapabilities`/`latestCapabilities`. Ships standalone migration script.
- **`@mavio/import-openapi`** — Loads OpenAPI 3 (JSON or YAML, URL or path) → `ToolDefinition[]` with `x-mavio-http` extension for router dispatch.
- **`@mavio/cache`** — ioredis-based `CapabilityCache` (TTL), `InvalidationBus` (pub/sub with origin-skip), `RateLimiter` (fixed-window).

### Added — Server (unified NestJS app)
- `POST /mcp` — MCP router. Handles `initialize`, `tools/list`, `tools/call` with namespaced tools (`serverId.tool`).
- OpenAPI-generated tools dispatched via direct HTTP; other transports go through `TransportManager`.
- `/api/servers` — admin CRUD.
- `/api/servers/:id/capabilities` — Inspector data source.
- `/api/imports/openapi` — trigger OpenAPI import.
- `ApiKeyGuard` — bearer-token check via `MAVIO_ADMIN_API_KEY`; dev mode open when unset.
- `CacheModule` — Redis pub/sub-driven capability cache invalidation across replicas.
- `RateLimitInterceptor` on `POST /mcp` — activates when `router.rateLimit.rpm > 0`; sets `x-ratelimit-*` headers.
- Config-driven boot — `servers[]` from `mavio.config.yaml` seeded into registry on startup.

### Added — CLI (`mavio`)
- `mavio init` — scaffold `mavio.config.yaml`.
- `mavio serve` — launch the server with a chosen config/port.
- `mavio import openapi --id --url|--path` — trigger OpenAPI import via admin API.
- `mavio servers list` — enumerate registered servers.

### Added — Web console (Next.js 15, App Router, Tailwind)
- `/` — servers list.
- `/servers/:id` — Inspector: tool list + JSON schema per tool from latest capability snapshot.
- `/playground` — pick server + tool, JSON args, invoke `/mcp`, latency-timed result.
- `/imports` — OpenAPI import form → auto-redirect to new server inspector.
- Typography + palette matched to the architecture overview artifact.

### Known gaps (intentional for MVP)
- No SQL / GraphQL / MCP-mirror importers yet.
- No health probes, no circuit breakers.
- No secret provider — bearer secrets read directly from env vars.
- No test suite — Phase 2.

## [0.0.0] — 2026-08-03
- Initial repo.

[Unreleased]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/viantonugroho11/Mavio-MCP/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/viantonugroho11/Mavio-MCP/releases/tag/v1.0.0
