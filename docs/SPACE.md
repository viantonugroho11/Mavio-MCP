# Mavio Space

Space lets a regular app (not an AI agent) call MCP tools over HTTP for a user who agreed to it.
It uses OAuth 2.1 and a small REST API. Design: [ADR-030](architecture/adr/ADR-030-mavio-space.md),
hosting: [ADR-034](architecture/adr/ADR-034-space-app-hosting.md).

## Turn it on

| Variable | Default | Purpose |
|---|---|---|
| `MAVIO_SPACE_ENABLED` | *unset* | `true` turns on `/space/oauth/*` and `/space/v1/*`. Otherwise they answer `404`. |
| `MAVIO_SPACE_REQUIRE_APP_APPROVAL` | `true` | `false` lets new apps work without an administrator activating them. |
| `MAVIO_SPACE_ACCESS_TTL` | `900` | Access token lifetime in seconds. |
| `MAVIO_SPACE_REFRESH_TTL` | `2592000` | Refresh token lifetime in seconds. |
| `MAVIO_SPACE_CODE_TTL` | `60` | Authorization code lifetime in seconds. |

`MAVIO_WEB_URL` must point at the console, because users give consent there.

## What an app may do

A call goes through only if **all** of these allow it:

1. The user's own roles (RBAC).
2. The scopes the user agreed to. They can never exceed the app's `allowedScopes`.
3. The app is active and the consent has not been revoked.

| Scope | Allows |
|---|---|
| `tools:read` | List and describe tools. |
| `server:<id>` | Call the tools of one server. |
| `tool:<server>.<tool>` | Call one tool. |
| `effect:read` | Limit the app to tools marked `read`. |
| `effect:destructive` | Also call tools marked destructive. Without an `effect:` scope, `read` and `write` tools run. |

An administrator must also clear an app for `effect:destructive`. Withdrawing the clearance takes effect
on the next call, for tokens already issued too.

These limits also hold when the user is an administrator: the app gets the scopes, not the user's full access.

## Connect an app

Register it in the console under **Space apps**, or with `POST /api/space/apps`. Use a `confidential` app if it has
a server that can keep a secret, and a `public` app for browsers and mobile. PKCE (`S256`) is required for both.

The client in `@mavio/sdk/space` has no dependencies and runs in browsers and Node.js 20 or later. The package is
not on npm yet; inside this repository, depend on it with `workspace:*`.

```ts
import { authorizeUrl, createPkcePair, createSpaceClient, exchangeCode, refreshTokens, resultJson } from "@mavio/sdk/space";

const baseUrl = "https://mavio.example.com";
const clientId = "...";
const redirectUri = "https://app.example.com/callback";

// 1. Send the user to Mavio. Keep `verifier` and `state` in the user's session.
const { verifier, challenge } = await createPkcePair();
const state = crypto.randomUUID();
const url = authorizeUrl({ baseUrl, clientId, redirectUri, state, challenge, scopes: ["tools:read", "server:petstore"] });

// 2. On the callback, check that `state` matches, then exchange the code.
let tokens = await exchangeCode({ baseUrl, clientId, redirectUri, code, verifier });

// 3. Call tools.
const space = createSpaceClient({
  baseUrl,
  getToken: async ({ refresh }) => {
    if (refresh) tokens = await refreshTokens({ baseUrl, clientId, refreshToken: tokens.refresh_token! });
    return tokens.access_token;
  },
});
const result = await space.tools.invoke("petstore.getPetById", { petId: 1 }, { idempotencyKey: "order-42" });
if (!result.isError) console.log(resultJson(result));
```

Confidential apps also pass `clientSecret` to `exchangeCode` and `refreshTokens`.

Refresh tokens change on every use. If a used one is sent again, Mavio assumes it was stolen and revokes all
tokens of that consent. When several requests can hit an expired token at once, share a single refresh between them.

## REST API

Send `Authorization: Bearer mst_...`. Cookies and `mk_` API keys are not accepted here.

| Method | Path | Notes |
|---|---|---|
| GET | `/space/v1/tools` | Tools this token may call. `?server=<id>` filters. Needs `tools:read`. |
| GET | `/space/v1/tools/{name}` | Input schema, and output schema when known. Needs `tools:read`. |
| GET | `/space/v1/openapi.json` | OpenAPI 3.1 for the same tools, for client generators. Needs `tools:read`. |
| POST | `/space/v1/tools/{name}:invoke` | The body is the tool's arguments. |

The OpenAPI document has one path per tool and is different for every token. Generate it again when scopes or servers change.

A tool that ran and failed answers `200` with `isError: true`. Other statuses mean the call was refused or the
upstream could not be reached:

| Status | Meaning |
|---|---|
| `401` | Token missing, expired or revoked. |
| `403` | Not allowed by roles, scopes or the effect limit. |
| `404` | No such tool. |
| `409` | Server not approved, the user has not connected their account for it, or a call with the same `Idempotency-Key` is still running. |
| `422` | Arguments rejected before the upstream was called, or an `Idempotency-Key` reused with different input. |
| `429` | Rate or session limit. |
| `502`, `503` | Upstream failed, or is paused after repeated failures. |

With an `Idempotency-Key` header, repeating a call within 24 hours returns the first result. `429` and `5xx` answers
are not kept, so a retry runs again. After a `502` the tool may already have run; check before repeating a write.

## See what apps did

- Audit rows with action `tool.invoke` carry `spaceAppId` and `spaceGrantId`. Refused calls are recorded with outcome `denied`.
- `mavio_space_invocations_total{app,outcome}` counts calls per app.
- Users see and revoke their consents in the console under **My grants**.

## Hosted Spaces

Mavio can also serve an app's static files in a sandboxed frame. The page has no token; it asks its parent window to run tools.

| Variable | Default | Purpose |
|---|---|---|
| `MAVIO_SPACE_HOSTING_ENABLED` | *unset* | `true` turns hosting on. |
| `MAVIO_SPACE_HOSTING_SECRET` | *required* | At least 32 characters. Signs frame URLs. |
| `MAVIO_SPACE_HOSTING_DIR` | `data/space-apps` | Where bundles are stored. Replicas need a shared volume. |

**Hosting is API-only for now.** The console has no page to upload a bundle or show the frame. Whoever embeds the
frame must handle its messages and forward them to `POST /api/space/apps/{id}/call`.

Rules for calls from a hosted page:

- The tool must be listed in `manifest.json` and allowed by the app's `allowedScopes`.
- A call runs with the viewer's rights, never more.
- Destructive tools ask for confirmation (`428 CONFIRMATION_REQUIRED`). "Always allow" on a destructive tool applies only
  to the owner; other viewers are still asked.
- In a **delegated** Space, viewers run the actions named in the manifest with the owner's rights, and cannot call tools
  directly. The owner's approval settings apply to everyone.

Turning on delegation, or activating a bundle that declares more tools, does not ask viewers to agree again. Tell them
yourself until that exists.

## Security notes

Reviewed in December 2026: PKCE downgrade, redirect matching, reuse of codes and refresh tokens, revoked consents, scope
escalation, destructive calls without clearance, cross-site consent and framing of the consent page. The review was done
by the authors, not by an outside party.

- The console refuses to be framed by other sites. Keep the `Content-Security-Policy` and `X-Frame-Options` headers if a proxy rewrites them.
- Never put a client secret in a browser or mobile app.
