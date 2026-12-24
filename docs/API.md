# HTTP API reference

All admin endpoints (`/api/*`) require RBAC. Send `Authorization: Bearer <api-key>` or a `mavio_sid` cookie from an OIDC login. `/mcp` and `/mcp/sse` accept unauthenticated MCP frames only in dev-open mode.

Error shape (non-MCP endpoints):

```json
{ "statusCode": 403, "error": "authz denied: missing tool:invoke on server=petstore" }
```

Error shape (MCP endpoints — JSON-RPC 2.0):

```json
{ "jsonrpc": "2.0", "id": 2, "error": { "code": -32001, "message": "server not found: petstore" } }
```

JSON-RPC error codes used by Mavio:

| Code | Meaning |
|---|---|
| `-32001` | Server / tool not found |
| `-32003` | RBAC denied |
| `-32010` | Circuit breaker open |
| `-32011` | Rate limit exceeded |
| `-32000` | Unexpected upstream error |

---

## MCP data plane

### `POST /mcp`

Any MCP JSON-RPC frame.

```json
{"jsonrpc":"2.0","id":1,"method":"tools/list"}
```

Optional query `?sid=<uuid>` fans the response onto an existing SSE session; HTTP responds `202` with an empty body.

`initialize` opens a Streamable HTTP session and returns its id in `Mcp-Session-Id`. Only the principal that opened a session can use it; others
get `404`. Notifications such as `notifications/initialized` get `202` without a body.

#### Resources

`resources/list` and `resources/read` cover the MCP servers for which an administrator turned resources on. URIs have the form `mavio://{server}/{encoded upstream uri}`.
Within a session, `resources/subscribe` and `resources/unsubscribe` follow a resource; `notifications/resources/updated` arrives on `GET /mcp`.
A session can follow 100 resources. Reading and following need `resource:read`. Space apps cannot use resources.

### `GET /mcp/sse`

Server-Sent Events. First frame is always:

```
event: endpoint
data: /mcp?sid=<uuid>
```

Followed by:

- `event: message` — JSON-RPC responses fanned in from `POST /mcp?sid=<uuid>`
- `event: notification` — `notifications/tools/list_changed`
- `: keep-alive` — 15s ping comment

### `WS /mcp/ws`

Full-duplex. Client sends JSON-RPC frames; server writes correlated responses. 15s WS ping.

---

## Servers

| Method | Path | Guard | Body |
|---|---|---|---|
| GET | `/api/servers` | `server:read` | — |
| GET | `/api/servers/:id` | `server:read` | — |
| GET | `/api/servers/:id/capabilities` | `server:read` | — |
| POST | `/api/servers` | `server:admin` | `ServerDescriptor` (auto-approves — admin infra path only) |
| GET | `/api/servers?status=pending\|approved\|rejected\|any` | `server:read` | default `approved` |
| DELETE | `/api/servers/:id` | `server:write` | — |
| GET | `/api/servers/:id/snapshots` | `server:read` | — |

---

`PUT /api/servers/:id/resources` (`server:admin`) with `{ enabled, pollSeconds? }` offers the resources of a stdio, SSE, WebSocket or Streamable HTTP
MCP server to clients. `pollSeconds` (default 30, minimum 5) is how often to look for changes when the server cannot announce them.

## Per-user credentials

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/servers/:id/credential` | session | Status for the caller: `{ required, label, configured, fields? }`. Secret values are never returned. |
| PUT | `/api/servers/:id/credential` | session | `{ values: { NAME: value } }` for multi-field servers, or `{ key }` for a single key. |
| DELETE | `/api/servers/:id/credential` | session | Removes the caller's credentials. |
| PUT | `/api/servers/:id/user-credential-spec` | `server:admin` | `{ fields: [{ name, label?, secret? }], label?, header?, scheme?, envVar? }`; `null` turns it off. |

A tool call without credentials returns `-32021` with `data: { serverId, label }`. See [UPSTREAM_AUTH](UPSTREAM_AUTH.md#per-user-api-keys-user-brings-own-key).

## Server accounts

One server can have several child accounts (for example Grafana prod and staging). Each account has its own
endpoint overrides and its own per-user credential. Tool definitions stay on the server; nothing is re-registered.

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/servers/:id/accounts` | `server:read` | List accounts: `{ id, label, isDefault, enabled, transportOverrides }`. Header and env values are masked. |
| POST | `/api/servers/:id/accounts` | `server:admin` | `{ label, transportOverrides? }`. Label is a slug (`a-z 0-9 _ -`, max 63). |
| PATCH | `/api/servers/:id/accounts/:accountId` | `server:admin` | `{ label?, enabled?, isDefault?, transportOverrides? }`. |
| DELETE | `/api/servers/:id/accounts/:accountId` | `server:admin` | Removes the account and its stored credential. The default account cannot be deleted. |
| POST | `/api/servers/:id/accounts/:accountId/test` | `server:read` + session | Live check: opens the account's endpoint with the caller's credential and runs `tools/list`. Returns `{ ok, accountId, latencyMs?, toolCount?, code?, error? }`. Upstream failures are `ok: false`, not HTTP errors. `code` is one of `disabled`, `credential_required`, `consent_required`, `upstream_error`, `timeout`, `transport_error`. Timeout is 10 s. |
| GET, PUT, DELETE | `/api/servers/:id/accounts/:accountId/credential` | session | Per-account version of the caller's credential routes above. |

Override keys by transport: `url` and `headers` for http/sse, `command`, `args` and `env` for stdio. An account cannot
change the transport type. Header and env values are returned as `***`. Sending `***` back for a key keeps the stored
value; any other string replaces it. The default account cannot be disabled or unset; set another account as default first.

Agents select an account with the namespaced name `serverId@accountId.toolName`, for example
`grafana@acc_3f9a1c0d2b7e4a10.query_prometheus`. Without the `@` part the call goes to the default account, so existing
clients keep working. `mavio_list_servers` lists a server's enabled accounts (`id`, `label`, `isDefault`) when it has more than one.

## Imports

| Method | Path | Guard | Notes |
|---|---|---|---|
| POST | `/api/imports/openapi` | `server:import.submit` | `{ id, url?, path?, baseUrl?, workspaceId, projectId, upstreamOAuthProvider? }` |
| POST | `/api/imports/sql` | `server:import.submit` | `{ id, dialect?: postgres\|mysql\|sqlite, dsn, tables?, readOnly?, workspaceId, projectId, upstreamOAuthProvider? }` |
| POST | `/api/imports/mongodb` | `server:import.submit` | `{ id, uri, database?, allowedCollections?, workspaceId, projectId, upstreamOAuthProvider? }` |
| POST | `/api/imports/redis` | `server:import.submit` | `{ id, url, workspaceId, projectId, upstreamOAuthProvider? }` |
| POST | `/api/imports/kafka` | `server:import.submit` | `{ id, brokers, allowedTopics?, workspaceId, projectId, upstreamOAuthProvider? }` |
| POST | `/api/imports/graphql` | `server:import.submit` | `{ id, endpoint, headers?, auth?, selectionDepth?, upstreamOAuthProvider? }` |
| POST | `/api/imports/mcp` | `server:import.submit` | `{ id, transport: stdio\|http\|sse, name?, upstreamOAuthProvider?, userCredential? }` |
| GET  | `/api/imports/pending` | `server:approve` | admin queue |
| POST | `/api/imports/:id/approve` | `server:approve` | — |
| POST | `/api/imports/:id/reject` | `server:approve` | `{ reason? }` |

All submissions land `approval_status='pending'` and are **not routable** until approved.
Router returns JSON-RPC `-32002` on dispatch against non-approved server IDs. See
[ADR-021](architecture/adr/ADR-021-import-approval-workflow.md).

`upstreamOAuthProvider` (optional) is stored as `metadata.upstreamOAuthProvider` on the
resulting server descriptor. When set, the router resolves a per-principal upstream credential
(e.g. RFC 8693 token-exchange to a KrakenD/Keycloak-fronted backend) before every dispatch —
see [UPSTREAM_AUTH.md](UPSTREAM_AUTH.md). The web console exposes it on every import tab.

---

## Event routes

A route runs a tool for each incoming event, as the principal it names. It works once approved.

| Method | Path | Guard | Notes |
|---|---|---|---|
| POST | `/api/events/routes` | `event:route.submit` | Create or replace a route. Replacing it takes its approval away. |
| POST | `/api/events/routes/:id/approve` | `event:route.approve` | — |
| POST | `/api/events/routes/:id/reject` | `event:route.approve` | `{ reason? }` |
| POST | `/api/events/:id` | the route's `auth` | Webhook endpoint. Webhook routes only. |

`sourceType` is `webhook`, `kafka` or `nats`. The last two need the broker in [`events`](CONFIGURATION.md) and
`match: { topic, filter? }`. `filter` is a list of `path=value` conditions that must all hold, such as `type=order.created,data.region=eu`;
other messages are skipped. Reading starts with messages sent after approval.

A message whose tool call fails is not sent again, since the tool may have done its work; look for it in the audit log. It is tried again
only when the tool did not run, for example because the server is rate limited. Later messages wait meanwhile. A crash can
make a message run twice, so use tools that tolerate it.

## Router (data-plane admin)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/router/capabilities` | Cached list of `serverId.toolName` |
| POST | `/api/router/invalidate` | Bust capability cache (`server:admin`) |

---

## Playground

| Method | Path | Guard | Notes |
|---|---|---|---|
| POST | `/api/playground/invoke` | `tool:invoke` | Body: `{ server, tool, args }` → `{ runId, latencyMs, response }` |
| GET | `/api/playground/runs` | `tool:invoke` | Query: `server?, limit?` |
| GET | `/api/playground/runs/:id` | `tool:invoke` | — |
| POST | `/api/playground/runs/:id/replay` | `tool:invoke` | Re-invokes with stored args |
| GET | `/api/playground/runs/export` | `tool:invoke` | Query: `server?, format=json|ndjson, limit? (≤1000)` |

---

## RBAC

A role limited to a workspace covers the servers, imports, snapshots, traces, playground runs and Space apps of that
workspace. Lists show only those. These need a role assigned without a workspace:

- Approving, registering, changing or deleting a `stdio` server, because it runs a command on the Mavio host.
- Everything that covers the whole server: principals, roles, API keys, local users, sign-in and upstream providers, the
  vault, plugins, event routes, MCP sessions and the audit log.

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/rbac/principals` | `workspace:admin` | — |
| POST | `/api/rbac/principals` | `workspace:admin` | `{ id, type, displayName, workspaceId }` |
| POST | `/api/rbac/principals/:id/keys` | `workspace:admin` | Returns `{ apiKey }` once. Store it. |
| GET | `/api/rbac/roles` | `workspace:admin` | Builtin + custom roles |
| GET | `/api/rbac/assignments` | `workspace:admin` | — |
| POST | `/api/rbac/assignments` | `workspace:admin` | `{ principalId, roleName, scope }` |
| DELETE | `/api/rbac/assignments/:id` | `workspace:admin` | — |

---

## Auth / OIDC

| Method | Path | Purpose |
|---|---|---|
| GET | `/auth/providers` | Public list — id + displayName for login UI |
| GET | `/auth/:providerId/login` | Redirects to IdP (PKCE, state, nonce, `?return_to=`) |
| GET | `/auth/:providerId/callback` | IdP redirects here; sets session cookie |
| POST | `/auth/logout` | Clears session |
| GET | `/auth/me` | Current principal |
| GET | `/api/auth/providers` | Admin: list all providers |
| GET | `/api/auth/providers/:id` | Admin: read one |
| PUT | `/api/auth/providers/:id` | Admin: upsert |
| DELETE | `/api/auth/providers/:id` | Admin: remove |

---

## Plugins

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/plugins` | `plugin:install` | Each plugin's status, permissions and last error |
| POST | `/api/plugins/:name/enable` | `plugin:install` | Approves the installed version and its permissions, then starts it |
| POST | `/api/plugins/:name/disable` | `plugin:install` | — |

A plugin whose version or permissions changed shows `needs_approval` and does not run until it is enabled again.
`POST /api/imports/plugin` (`server:import.submit`) with `{ id, workspaceId, projectId, importer, input }` imports through a plugin. The plugin runs when the import is approved.

## Marketplace

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/marketplace?q=` | `plugin:install` | `{ enabled, results }` |
| GET | `/api/marketplace/get?name=` | `plugin:install` | Full entry incl. sha256 + signature |

Disabled if `MAVIO_MARKETPLACE_URL` unset; returns `{ enabled: false, results: [] }`.

---

## Audit

| Method | Path | Guard | Notes |
|---|---|---|---|
| GET | `/api/audit?actor=&action=&outcome=&since=&limit=` | `audit:read` | Cap 500 |

---

## Observability

| Method | Path | Purpose |
|---|---|---|
| GET | `/metrics` | Prometheus text exposition. `Cache-Control: no-store`. Unauthenticated (scrape network isolation is your problem). |
| GET | `/healthz` | Liveness — always 200 while process is up |
| GET | `/readyz` | Readiness — 200 when DB + Redis reachable |
