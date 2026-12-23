# Plan: multiple child accounts per MCP server

Base: `main` @ `491017e` (after PR #42, per-user credentials).
Status: done, all six phases. Section 1 describes the code before this work. Tests for breaker and rate-limit isolation: `apps/server/src/router-accounts.test.ts`. UI: `apps/web/src/components/server-accounts.tsx`.

## 1. Current state (verified in code on main)

| Area | Today | File |
|---|---|---|
| Server identity | One row per MCP server, `id` is the only key | `packages/registry/src/migrations.ts:27` (`servers`) |
| Transport | `transport jsonb` on the server row (URL/command/env) | same |
| Tool namespace | `serverId.toolName`, split on first `.` | `apps/server/src/router.service.ts:348-350` |
| Per-user credential | `principal_upstream_credentials`, unique `(principal_id, provider_id)` | `migrations.ts:221` |
| Credential key | `provider_id = user-key:${serverId}` | `apps/server/src/upstream-auth.module.ts:115` |
| Dispatch auth | `resolveForDispatch(principal, descriptor)` loads by `descriptor.id` | `upstream-auth.module.ts:176` |
| Credential API | `api/servers/:id/credential` (GET/PUT/DELETE) | `apps/server/src/user-credentials.controller.ts:22` |
| Breaker | keyed by `serverId` | `router.service.ts` (`breaker.execute(serverId, …)`) |
| Rate limit | scope `${serverId}:${principal.id}` | `router.service.ts:382` |
| Approval / RBAC scope | `descriptor.id` | `router.service.ts` (`spaceScopeAllows`) |
| Capabilities cache | keyed by `serverId` | `router.service.ts:138` |

Conclusion: no account dimension exists anywhere. One server = one credential = one breaker = one rate bucket.

The UI in the earlier screenshot (Accounts list, "Add account", "Set default") is **not** in this repo on any branch checked.

## 2. Target model

- Tool definitions stay per server. Do not duplicate `servers` rows.
- New table `server_accounts`:
  - `id text pk`, `server_id text fk servers(id) on delete cascade`
  - `label text`, `is_default bool`, `enabled bool`
  - `transport_overrides jsonb` (URL / env / headers; same transport type as the server)
  - `created_at`, `updated_at`
  - unique `(server_id, label)`; partial unique index `(server_id) where is_default`
- Credential key becomes account-scoped: `provider_id = user-key:${accountId}`. The unique constraint `(principal_id, provider_id)` stays unchanged, so no change to `principal_upstream_credentials`.
- Runtime key for breaker, rate limit, and cache: `${serverId}:${accountId}`. Tool list and approvals stay at `serverId`.

## 3. Migration (backward compatible)

1. Create `server_accounts` table.
2. For each existing server, insert one account `label='default'`, `is_default=true`, `transport_overrides='{}'`.
3. Rewrite `principal_upstream_credentials.provider_id` from `user-key:${serverId}` to `user-key:${defaultAccountId}`. Done in one transaction, idempotent (`WHERE provider_id LIKE 'user-key:%'` and no account id match yet).
4. Callers that send no account selector resolve to the default account. Existing clients keep working unchanged.

Rollback: keep the old provider id mapping in a down step; document it.

## 4. Routing

Tool call selects account. Two options (decision A):

- **A1 (recommended):** namespaced name `serverId@accountId.toolName`. Visible in `tools/list`, works with any MCP client, no schema change to tools.
- **A2:** reserved argument `_account` injected into each tool's input schema. Cleaner names, but agents must read the schema and it pollutes every tool.

Unset selector = default account. Unknown account = JSON-RPC error `-32002` with the list of valid labels.

Dispatch path changes:
1. Parse `serverId`, optional `accountId`.
2. Load account row; reject if `enabled=false`.
3. `resolveForDispatch(principal, descriptor, account)`; provider id from account id.
4. Transport: merge `transport_overrides` over `descriptor.transport`.
5. Breaker / rate limit / metrics labels include account label (keep cardinality low: label, not id).

## 5. Credential isolation

- Lookup is always `(principal_id, accountId)`. A principal cannot read another principal's account credential (same as today).
- Account belongs to one server; deleting a server cascades accounts and credentials become orphaned rows. Add a cleanup job or cascade on `provider_id` prefix (decision needed; default: delete orphan rows in the same transaction).
- Audit log `resource.providerId` already carries the id; add `accountId` to metadata.

## 6. API

New endpoints (all under `api/servers/:id/accounts`):
- `GET` list accounts with per-caller credential status
- `POST` create (label, transport_overrides)
- `PATCH /:accountId` rename, enable/disable, set default, edit overrides
- `DELETE /:accountId` (refuse if it is the only account)
- `POST /:accountId/test` connection test, reuses capability fetch path

Existing `api/servers/:id/credential` stays and maps to the default account (back-compat). Add `api/servers/:id/accounts/:accountId/credential` for the new path.

## 7. UI

On the server detail page: "Accounts (n)" card, per-row status, actions: Set default, Edit label, Enable/Disable, Test, Connect/Disconnect, Delete. "Add account" opens the same Connect dialog (`connect-dialog.tsx`) with label + overrides fields.

## 8. Tests

- Migration: existing server gets default account; credential provider id rewritten; idempotent second run.
- Router: unset selector → default; valid selector → account transport and credential; disabled account → error; unknown label → `-32002`.
- Isolation: principal A cannot dispatch with principal B's account credential.
- Breaker and rate limit: failure on account X does not open breaker for account Y.
- Back-compat: existing `api/servers/:id/credential` tests still pass unchanged.

## 9. Phases

1. Schema + migration + repo layer (no behaviour change).
2. Dispatch resolves account; default account path only; tests 1–3.
3. Account selector in routing (A1 or A2) + breaker/rate-limit keys + tests 4–5.
4. Accounts API.
5. UI (accounts card, add/edit dialog).
6. Docs and CHANGELOG, version bump.

Each phase is one PR, merged in order. Phase 1–3 is the minimum for "one tool, many accounts" at the backend.

## 10. Open decisions

- **A:** selector form, `serverId@accountId.tool` (recommended) or `_account` argument.
- **B:** transport per account: same-type overrides only (recommended) or allow different transport type.
- **C:** scope now: backend phases 1–3 first, UI later (recommended), or full stack in one PR.
- **D:** RBAC/approvals: per server (recommended for now) or per account.
- **E:** orphan credential cleanup on server delete: delete in same transaction (recommended).

## 11. Risks

- Credential migration rewrites live rows. Needs a backup note and a dry-run query before deploy.
- Namespaced selector changes tool names visible to agents. Keep the unqualified name working as default alias.
- Breaker/rate limit keys change shape; metrics dashboards that filter by `server` label need a check.
- Stdio transport per account spawns one process per account. Limit or document.
