# Plan: fixes and additions after v1.13.0

Date: 2026-12-23. Baseline: `main` at `fa5de21`. Status: proposed.

Findings come from reading the code, the CI logs and the published release.
Nothing here was reproduced against a running server.

## Phase 0: repair the release (now)

| # | Problem | Evidence | Fix |
|---|---|---|---|
| 0.1 | The `install.sh` default install is broken | `v1.13.0` is marked Latest but has no assets; `releases/latest/download/*` returns 404. The macOS job never got a runner, so `github-release` was skipped | Re-run the failed jobs of run 51086729023 |
| 0.2 | `npm i -g mavio-mcp` has never worked | The registry returns 404 for the package. The v1.12.0 publish failed with E404, which usually means the token cannot publish | Owner replaces `NPM_TOKEN` with one allowed to create the package, then re-run |
| 0.3 | A release becomes Latest before its binaries exist | The `v1.13.0` release was created by hand 2 seconds before the workflow started | Workflow creates a draft, uploads assets, then publishes; stop creating releases by hand |

Done when: the installer succeeds on macOS and Linux, and `npm view mavio-mcp version` prints the current version.

## Phase 1: security (v1.13.1)

| # | Problem | Location | Fix |
|---|---|---|---|
| 1.1 | In `multi` mode without `MAVIO_ADMIN_API_KEY`, every request, including one with no credential or a wrong key, becomes `dev` with scope `*`. The server also listens on all interfaces, and Helm's default `secretEnv` is empty | `apps/server/src/principal-resolver.ts`, `auth-mode.ts` | Refuse to start without the key unless an explicit `MAVIO_DEV_OPEN=1` is set, and bind to loopback in that mode. Make Helm fail when the key is missing. Breaking: call it out in the changelog |
| 1.2 | Unsigned plugins are accepted even when a public key is configured, contradicting `SECURITY.md` | `packages/marketplace/src/index.ts`, `download()` | Require a signature whenever a key is configured |
| 1.3 | Traces can store secrets: `client_response` is not redacted, and redaction matches exact key names, so `access_token`, `refresh_token`, `client_secret` and `apiKey` pass through. Error traces are always captured | `packages/registry/src/trace-repo.ts` | Redact all four bodies; match on key patterns |
| 1.4 | Trace detail and replay pass the trace ID as the server ID in the permission check, so server-scoped roles are evaluated against the wrong resource | `apps/server/src/trace.controller.ts` | Load the trace, then authorize against its `server_id` (and tool for replay) |
| 1.5 | 23 open Dependabot alerts. Runtime: `cross-spawn`, `parse5`, `dompurify`, `zod` (4.1.13), `katex`, `minimatch`, reached through the docs site (`nextra`); `protobufjs` through OpenTelemetry. Development: `vite` | `pnpm-lock.yaml` | Upgrade parents or add pnpm overrides. Handle PR 43 (vite 8 is a major jump; 6.4.6 has the fix) and close PRs 2 and 9 if superseded |

Each of 1.1 to 1.4 starts with a failing test.

**Update 2026-12-23:** done on branch `fix/security-1.13.1`. Two holes found on the way were worse than
the list above: `/mcp` and `/mcp/ws` accepted anonymous tool calls even with an admin key set, and
`/admin/sessions` had no authentication. For 1.1 the server fails closed and warns instead of refusing
to start, because a deployment that signs in through OIDC or a proxy does not need an admin key.
`nextra` stays on zod 4.1.13 because newer versions break it.

## Phase 2: reliability

| # | Problem | Fix |
|---|---|---|
| 2.1 | No code deletes old `invocation_traces`, `audit_logs`, `space_auth_codes` or `space_refresh_tokens`. `purgeExpiredTokens()` exists but has no caller | Retention job in the server, using a Postgres advisory lock so one replica runs it. Defaults from the ADRs: traces 7 days, audit 90 days |
| 2.2 | Trace write failures are silently dropped | Count them in a metric and log at a limited rate |
| 2.3 | No package defines a `lint` script, so `pnpm lint` checks nothing | Add a linter, including the ADR-006 import-boundary rule, and run it in CI |
| 2.4 | `apps/web`, `apps/cli`, `plugin`, `config` and all five importers have no tests | Start with importers (parsing plus one real call each) and config. Then Playwright smoke tests: login, import, invoke, connect account |
| 2.5 | Cross-replica sessions have no failover test (ADR-027 item 3) | Two-replica test with one killed mid-call |

**Update 2026-12-23:** implemented on branch `feat/reliability-phase2`. `apps/cli` and `plugin` still
have no tests. The new tests exposed defects that were fixed along the way: OpenAPI specs with a
relative server URL or `$ref` bodies, per-user credentials never reaching the backend, and `scope`
being ignored on role assignments. Both gaps left open then are closed: `SIGTERM` waits for calls
in flight (v1.15.0), and roles scoped to a workspace work on the admin API (next release).

## Phase 3: finish what is started

Status: implemented for the next release. Still open: a console page for hosted Spaces, asking viewers again when a hosted Space
gains rights, `mavio trace` CLI commands, and grouping composed calls in the Inspector.

1. **Mavio Space (ADR-030, ADR-034).** Record the app ID in `tool.invoke` audit rows and metrics; today a call made by an app looks like a direct call by the user. Then a security review, `docs/SPACE.md`, OpenAPI generation, and a client SDK.
2. **Meta-tool surface (ADR-029 items 5 to 8).** Batch and compose execution, then `router.toolSurface` so clients load a few meta-tools instead of every schema.
3. **Trace Inspector (ADR-020).** Capture, UI and replay exist. Missing: schema drift (`schemaDiff` is always `null`) and accurate fail stages (only `backend` and `transform_response` are ever set).
4. **Documentation debt.** Many ADRs still say Proposed with unchecked items although the code shipped. The multi-account plan also lists finished work as open.

## Phase 4: decide before building

Status 2026-12-23: the first three items are implemented on `feat/phase4`. Tenant isolation is not started. The ADRs list what is still open in each.

- **Plugin sandbox (ADR-008).** Plugins are imported into the server process with full access. Needed before promoting third-party plugins.
- **Broker events (ADR-022).** Webhooks work; no Kafka or NATS adapter is registered.
- **stdio bridge (ADR-026)** and **resource subscriptions (ADR-028).** Not started. Build on user demand.
- **Tenant isolation (ADR-011).** `workspace_id` exists, but there is no row-level security. Needed only for hosting untrusted tenants together.

## Suggested pull requests

1. Release workflow (0.3)
2. Authentication default (1.1), on its own because it is breaking
3. Marketplace signature, trace redaction and trace authorization (1.2 to 1.4)
4. Dependencies (1.5)
5. Retention job (2.1, 2.2)
6. Lint, then tests (2.3 to 2.5)
7. Space audit attribution, then the rest of Phase 3
