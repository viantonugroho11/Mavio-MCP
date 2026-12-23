# Architecture Decision Records — Mavio-MCP

Every non-trivial architectural decision lives here as an immutable, numbered record. New decisions get a new ADR; changes supersede rather than edit.

## Index

| ID | Title | Status |
|---|---|---|
| [ADR-001](ADR-001-nestjs-backend.md) | NestJS for backend services | Accepted |
| [ADR-002](ADR-002-postgres-primary-store.md) | PostgreSQL as primary datastore | Accepted |
| [ADR-003](ADR-003-redis-cache-coordination.md) | Redis for cache & coordination | Accepted |
| [ADR-004](ADR-004-pnpm-turborepo-monorepo.md) | pnpm workspaces + Turborepo | Accepted |
| [ADR-005](ADR-005-single-mcp-endpoint-router.md) | Single MCP endpoint via Router | Accepted |
| [ADR-006](ADR-006-clean-architecture-interface-first.md) | Clean architecture with interface-first packages | Accepted |
| [ADR-007](ADR-007-yaml-config-source-of-truth.md) | YAML config as single source of truth | Accepted |
| [ADR-008](ADR-008-plugin-sandbox-workers-then-isolated-vm.md) | Sandbox plugins in worker_threads → isolated-vm | Accepted |
| [ADR-009](ADR-009-rbac-builtin-opa-cedar-adapter.md) | RBAC built-in, OPA/Cedar as adapter | Accepted |
| [ADR-010](ADR-010-prometheus-opentelemetry.md) | Prometheus + OpenTelemetry for observability | Accepted |
| [ADR-011](ADR-011-multi-tenancy-isolation.md) | Multi-tenancy isolation model | Proposed |
| [ADR-012](ADR-012-schema-migration-tool.md) | Schema migration & evolution strategy | Accepted (partial) |
| [ADR-013](ADR-013-secret-rotation-lifecycle.md) | Secret rotation & revocation lifecycle | Proposed |
| [ADR-014](ADR-014-open-source-license.md) | Open-source license & dual-license posture | Proposed |
| [ADR-015](ADR-015-user-identity-model.md) | User identity & lifecycle model | Accepted |
| [ADR-016](ADR-016-audit-trail.md) | Audit trail — capture, storage, query | Accepted (partial) |
| [ADR-017](ADR-017-client-connection-model.md) | Client connection model — Router-only surface | Accepted |
| [ADR-018](ADR-018-per-principal-upstream-oauth-vault.md) | Per-principal upstream OAuth token vault + injection middleware | Accepted (partial) |
| [ADR-019](ADR-019-vault-key-rotation.md) | Vault key-encryption-key rotation (envelope encryption) | Accepted (partial) |
| [ADR-020](ADR-020-trace-inspector.md) | Trace Inspector — per-invoke transform tracing, replay, schema-drift | Accepted (partial) |
| [ADR-021](ADR-021-import-approval-workflow.md) | Import approval workflow (submit → admin approve/reject) | Accepted |
| [ADR-022](ADR-022-event-bridge.md) | Event Bridge — webhook/stream ingress + notification bus egress | Accepted (partial) |
| [ADR-023](ADR-023-streamable-http-transport.md) | Streamable HTTP transport (MCP 2025-03 mode B) | Accepted |
| [ADR-024](ADR-024-resumable-streams.md) | Resumable streams — `Last-Event-ID` replay + EventStore | Accepted |
| [ADR-025](ADR-025-session-as-operational-unit.md) | Session as operational unit — quota, loop guard, trace | Accepted |
| [ADR-026](ADR-026-transport-bridge.md) | Transport bridge — stdio/SSE upstream to Streamable HTTP | Proposed |
| [ADR-027](ADR-027-session-migration.md) | Session continuity across replicas (shared SessionStore) | Accepted (partial) |
| [ADR-028](ADR-028-resource-subscription-fanout.md) | Resource subscription fan-out + polling shim | Proposed |
| [ADR-029](ADR-029-meta-tool-surface.md) | Meta-tool surface — search, schema, execute instead of a flat tool list | Accepted |
| [ADR-030](ADR-030-mavio-space.md) | Mavio Space — registered apps call MCP tools on behalf of users | Accepted |
| [ADR-031](ADR-031-domain-restricted-oidc.md) | Domain-restricted OIDC sign-in (Google Workspace and others) | Accepted (partial) |
| [ADR-032](ADR-032-one-command-install.md) | One-command install and the `mavio` CLI | Accepted (partial) |
| [ADR-033](ADR-033-builtin-tools.md) | Built-in tools (`mavio-builtin`): fetch, files, browser, deploy | Accepted (partial) |
| [ADR-034](ADR-034-space-app-hosting.md) | Space app hosting — serve a registered app's static bundle inside Mavio | Accepted (partial) |

## Template
New ADRs must follow [`ADR-000-template.md`](ADR-000-template.md).
