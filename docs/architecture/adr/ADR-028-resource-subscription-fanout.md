# ADR-028: Resource subscription fan-out over Streamable HTTP

**Status:** Accepted (partially implemented)
**Date:** 2026-10-04
**Deciders:** Platform Architecture
**Depends on:** ADR-022 (egress bus), ADR-023, ADR-027

## Context
ADR-022 defines an egress notification bus across replicas. What is missing
is the MCP-facing layer: `resources/subscribe` and
`notifications/resources/updated` semantics on top of it. Without it, each
downstream session that subscribes to an upstream resource opens its own
upstream subscription. N agents watching the same resource means N upstream
subscriptions, and many upstreams do not support subscriptions at all.

## Decision
The gateway owns subscriptions and dedupes them upstream.

- Subscription registry: `resourceUri → Set<sessionId>`, in the shared store
  (ADR-027).
- First subscriber triggers one upstream subscription; the last unsubscribe
  (or session expiry) tears it down after a grace period.
- Upstream change → publish once on the ADR-022 bus → each replica delivers
  `notifications/resources/updated` to its local subscribed sessions.
- **Polling shim** for upstreams without subscribe support: optional
  `poll: { interval, hash: etag|body }`, which emits an update only on change.
  This makes resources on OpenAPI/SQL/GraphQL imports subscribable.
- RBAC re-checked at delivery time, so a revoked principal stops receiving updates.
- Event Bridge ingress (webhooks) can mark resources updated, which gives
  push without polling.

## Options Considered
### Option A: Pass-through subscriptions per session
Simple; O(N) upstream load; no support for non-MCP upstreams.
### Option B: Gateway-owned, deduped subscriptions + polling shim (chosen)
### Option C: Expose the bus directly (topics) to clients
Non-standard; clients would need custom code.

## Trade-off Analysis
The polling shim costs upstream load and adds latency equal to the interval.
It stays opt-in per resource with a minimum interval guard. Dedup assumes the
upstream resource is identical for all principals; resources whose content
varies per principal must be keyed `(uri, principalId)`.

## Consequences
- Turns REST/SQL backends into "live" MCP resources, which no plain MCP server offers.
- Delivery to disconnected sessions relies on ADR-024 replay.

## Implementation status (2026-12-23)
Built for upstream MCP servers. Resources of OpenAPI, SQL and GraphQL imports are not.

- An administrator turns resources on per server. Reading needs the new `resource:read` permission. Space apps cannot read resources.
- Upstream URIs appear as `mavio://{server}/{encoded uri}`.
- Subscriptions are kept in Redis. One replica at a time watches a resource, holding a 30-second lease. It uses
  `resources/subscribe` on stdio, SSE and WebSocket servers that support it, and polls otherwise. Streamable HTTP servers are always polled.
- A hash of the last content lets the next replica report a change made while nobody was watching. An update can
  be sent twice, but the notification carries only the URI.
- When credentials are per user, each user has their own watch.
- Updates go straight to the session's Streamable HTTP stream (ADR-024, ADR-027), not through the ADR-022 bus.
- A session can now be used only by the principal that opened it.

A stdio server in `per-session` mode gets a separate process for watching, so changes it keeps in its own memory are not seen. Use `shared` for such servers.

## Action Items
1. [x] Implement `resources/subscribe`/`unsubscribe` in the router.
2. [x] Subscription registry on top of the ADR-027 store.
3. [x] Polling with change detection.
4. [x] E2E with 2 replicas.
5. [ ] Resources for OpenAPI, SQL and GraphQL imports.
6. [ ] Let a webhook mark a resource as updated.
7. [ ] `resources/templates/list` (returns an empty list) and `list_changed`.
