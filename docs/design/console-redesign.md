# Console redesign: audit and plan

Scope: `apps/web` only. No backend changes. Every screen reads an endpoint that already exists.

## Stack

- Next.js 15 App Router, React 18, Tailwind 3. No component library, no state library.
- API clients: `src/lib/api.ts` (registry, imports, playground, traces, inspector, auth) and `src/lib/space-api.ts` (Mavio Space).
- Auth: session cookie `mavio_sid` (multi-user) or single-user mode (`MAVIO_AUTH_MODE`). `src/middleware.ts` guards routes.
- Runtime config injected by the root layout (ADR-032).
- No web lint script and no web tests; validation is `tsc --noEmit` and `next build`.

## Design read

Operator console for developers who run Mavio. Graphite surfaces, one teal accent kept from the existing brand, patch-point wordmark kept as the identity motif. Fonts kept: Schibsted Grotesk (UI), JetBrains Mono (identifiers, payloads).
Dials: ENERGY 1 / RHYTHM 2 / MOTION 1. Dark-first because the brief asks for it; no light toggle yet.

## Feature inventory

| Area | Route (before) | Route (after) | API | Notes |
|---|---|---|---|---|
| Server list | `/` | `/servers` | `GET /api/servers` | Search, status/source filters, sort |
| Overview | none | `/` | servers, `/api/traces`, `/api/playground/runs`, `/readyz` | Counts are computed from real responses only |
| Server detail | `/servers/[id]` | same | `GET /api/inspector/:id` | Tabs: tools, resources, prompts, connection. Delete uses existing `DELETE /api/servers/:id` |
| Capability history | `/servers/[id]/history` | same | snapshots + diff | |
| Traces (per server) | `/servers/[id]/traces` | same | `GET /api/traces?server=` | |
| Trace detail + replay | `/servers/[id]/traces/[traceId]` | same | `GET /api/traces/:id`, `POST .../replay` | |
| Traces (all servers) | none | `/traces` | `GET /api/traces` | |
| Add source | `/imports` | same | OpenAPI, SQL, GraphQL, MCP importers | |
| Pending approval | `/imports/pending` | same | pending, approve, reject | Reject reason via dialog, not `window.prompt` |
| Tool explorer | per server only | `/tools` | capabilities per server | Links into playground with `?server=&tool=` |
| Playground | `/playground` | same | `POST /api/playground/invoke` | Split pane, schema reference, example args, Cmd/Ctrl+Enter |
| Run history | `/playground/history` | same | `GET /api/playground/runs` | |
| Principals, roles, keys | none | `/access` | `/api/rbac/*` | API key shown once, masked by default |
| Space apps | `/space/apps`, `/space/apps/[id]` | same | Space admin API | |
| My grants | `/space` | same | `/api/space/me/grants` | |
| Consent | `/space/consent` | same | Space OAuth | Shown without the shell chrome |
| Audit log | none | `/audit` | `GET /api/audit` | |
| Metrics | none | `/metrics` | `GET /metrics` (Prometheus text) | Parsed client-side, current values only |
| System | none | `/system` | `/healthz`, `/readyz`, `/api/admin/vault/status`, `/api/plugins` | Plugin enable/disable |
| Sign in | `/login` | same | `/auth/providers`, local login | |

## Not built (no backend for it)

- Workspace switcher: no list-workspaces endpoint. The shell shows the signed-in principal's workspace as a label only.
- OIDC provider config, mTLS config, rate-limit and circuit-breaker state: configured in `mavio.config.yaml`, not exposed over HTTP.
- Metrics charts over time: `/metrics` is a point-in-time scrape; history lives in Prometheus.
- Vault rotate/retire: endpoints exist but are operator actions with re-encryption side effects; left to the CLI.

## Phases

1. Tokens (CSS variables, dark), shared UI primitives in `src/components/ui/`.
2. Shell: grouped sidebar, top bar with breadcrumbs, command palette (Cmd/Ctrl+K).
3. Core pages: overview, servers, server detail, tools, playground.
4. Supporting pages: traces, imports, access, space, audit, metrics, system, login.
5. Validation: typecheck, build, browser click-through.
