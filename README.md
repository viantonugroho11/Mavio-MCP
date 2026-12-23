<div align="center">

# Mavio-MCP

**One authenticated MCP endpoint for every API, database and MCP server you run.**

Import OpenAPI, SQL, GraphQL or existing MCP servers. Mavio republishes them as namespaced MCP tools, checks who may call what, and records every call.

[![CI](https://github.com/viantonugroho11/Mavio-MCP/actions/workflows/ci.yml/badge.svg)](https://github.com/viantonugroho11/Mavio-MCP/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/viantonugroho11/Mavio-MCP?sort=semver)](https://github.com/viantonugroho11/Mavio-MCP/releases)
[![License](https://img.shields.io/github/license/viantonugroho11/Mavio-MCP)](LICENSE)
[![Node](https://img.shields.io/badge/node-%E2%89%A522.19-339933?logo=node.js&logoColor=white)](package.json)
[![MCP](https://img.shields.io/badge/MCP-Streamable%20HTTP-8A2BE2)](https://modelcontextprotocol.io)

[Docs](https://viantonugroho11.github.io/Mavio-MCP/) · [Quick start](#quick-start) · [Features](#features) · [Architecture](docs/architecture/mavio-mcp-architecture.md) · [Changelog](CHANGELOG.md) · [Releases](https://github.com/viantonugroho11/Mavio-MCP/releases)

</div>

```
  OpenAPI ─┐                                  ┌─▶ AI clients    POST/GET /mcp (Streamable HTTP), SSE, WebSocket
  SQL     ─┤                                  │
  GraphQL ─┼─▶  Mavio  (registry · router ·  ─┤
  MCP     ─┘           RBAC · audit · traces) └─▶ Plain apps    REST /space/v1 with OAuth 2.1 (Mavio Space)
```

Mavio is an **MCP gateway**, not an agent framework, LLM orchestrator or workflow engine.

## Contents

- [Why Mavio](#why-mavio)
- [Features](#features)
- [Quick start](#quick-start)
- [Connect an MCP client](#connect-an-mcp-client)
- [Call tools from a regular app (Mavio Space)](#call-tools-from-a-regular-app-mavio-space)
- [Sign-in modes](#sign-in-modes)
- [Documentation](#documentation)
- [Project layout](#project-layout)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Why Mavio

| You have | Mavio gives you |
|---|---|
| REST APIs, but agents speak MCP | Import the OpenAPI spec; every operation becomes a tool |
| Data in Postgres, not behind an API | Import the schema read-only; every table becomes a `select_*` tool |
| Every client wired to every backend | One endpoint; all backends namespaced as `serverId.toolName` |
| MCP servers with no auth, RBAC or audit | OIDC, API keys, 4-scope RBAC, audit log, rate limits in front of them |
| Users who need their own upstream credentials | A per-user OAuth vault injects the right token on each call |
| Non-AI apps that need the same tools | Mavio Space: a REST gateway with OAuth 2.1 consent per user |

## Features

**Import and route**
- Importers for OpenAPI v3, Postgres, GraphQL and existing MCP servers (stdio, HTTP, SSE). Imports wait for admin approval before they are routable.
- Downstream transports: MCP Streamable HTTP with resumable streams (`Last-Event-ID`), SSE and WebSocket.
- Capability cache, circuit breaker, per-server rate limits, result size cap, and `read` / `write` / `destructive` labels on every tool.
- Meta-tools to find tools and run them in batches or chains. Clients can load four tools instead of hundreds (`router.toolSurface`).

**Identity and access**
- API keys, local users, OIDC (Google, Okta, Keycloak, …), trusted-proxy SAML headers and native mTLS.
- Sign-in limited by domain, with Google Workspace `hd` checks and an admin list kept in YAML.
- Single-user mode for one person on one machine: no sign-in, console opens on the dashboard.
- 4-scope RBAC (workspace, project, server, tool), with optional OPA or Cedar.
- Per-user upstream OAuth vault with envelope encryption and rotatable keys.
- Per-user API keys and env vars: users connect a server with their own credentials from the console.
- Multiple accounts per server: one tool, several instances (for example prod and staging), each with its own credentials.

**Mavio Space**
- Register apps that call MCP tools over plain REST on behalf of a user.
- OAuth 2.1 authorization code with mandatory PKCE, refresh token rotation and reuse detection.
- Effective access = the user's RBAC ∧ the scopes they granted ∧ an effect ceiling. Destructive tools need admin approval.

**Operate**
- Web console: servers, Playground, Inspector, trace timeline with replay, audit log, Space apps and grants.
- Prometheus `/metrics`, OpenTelemetry traces, sessions shared across replicas through Redis.
- Docker image, Helm chart and Kubernetes manifests. Plugin SDK and signed marketplace.

The full list with config flags is in **[docs/FEATURES.md](docs/FEATURES.md)**.

## Quick start

Requires **Docker**. Install the `mavio` command with npm (Node 22.19+):

```bash
npm i -g mavio-mcp
```

or without Node, on macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/viantonugroho11/Mavio-MCP/main/install.sh | sh
```

Start Mavio and import an API:

```bash
mavio up                       # console http://localhost:3000, MCP http://localhost:4000/mcp
mavio import openapi --id petstore --url https://petstore3.swagger.io/api/v3/openapi.json
mavio import approve petstore
```

`mavio up` creates `~/.mavio` with a config and generated secrets, starts Postgres, Redis, the server and the console, and prints the admin API key once. Add `--single-user` to skip sign-in on your own machine.

| Command | Does |
|---|---|
| `mavio up` / `mavio down` | Start or stop everything |
| `mavio status` · `mavio logs [server]` · `mavio doctor` | Check what is running and why it isn't |
| `mavio open` | Open the console |
| `mavio import …` · `mavio servers list` | Add and list MCP servers |

Building from source, Helm and Kubernetes: **[docs/INSTALL.md](docs/INSTALL.md)** and **[CONTRIBUTING.md](CONTRIBUTING.md)**.

## Connect an MCP client

Point any MCP client at one URL:

```json
{
  "mcpServers": {
    "mavio": {
      "url": "http://localhost:4000/mcp",
      "headers": { "Authorization": "Bearer <api-key>" }
    }
  }
}
```

Use the admin key that `mavio up` prints, or a scoped key per client (see [docs/USAGE.md](docs/USAGE.md)). Single-user mode needs no key.

| Transport | Endpoint | Use when |
|---|---|---|
| Streamable HTTP | `POST` / `GET` / `DELETE /mcp` | Default for current MCP clients; sessions and resumable streams |
| SSE | `GET /mcp/sse` | Older HTTP+SSE clients |
| WebSocket | `WS /mcp/ws` | Full-duplex clients |

Call a tool by its namespaced name (`$KEY` is your API key):

```bash
curl -s -X POST http://localhost:4000/mcp \
  -H "authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call",
       "params":{"name":"petstore.getPetById","arguments":{"petId":1}}}' | jq
```

More scenarios: **[docs/USAGE.md](docs/USAGE.md)**.

## Call tools from a regular app (Mavio Space)

Enable Space with `MAVIO_SPACE_ENABLED=true`, register an app in the console under **Space**, then use the standard OAuth 2.1 flow:

1. Send the user to `GET /space/oauth/authorize` with `client_id`, `redirect_uri`, `scope` and a PKCE `code_challenge`.
2. Exchange the returned code at `POST /space/oauth/token` for an access token (`mst_…`) and a refresh token.
3. Call tools as that user:

```bash
curl -s http://localhost:4000/space/v1/tools \
  -H "authorization: Bearer $MAVIO_SPACE_TOKEN"

curl -s -X POST "http://localhost:4000/space/v1/tools/petstore.getPetById:invoke" \
  -H "authorization: Bearer $MAVIO_SPACE_TOKEN" \
  -H "content-type: application/json" \
  -H "idempotency-key: $(uuidgen)" \
  -d '{"petId":1}'
```

Full guide, with a TypeScript client: [docs/SPACE.md](docs/SPACE.md).

## Sign-in modes

| Mode | Set | Behavior |
|---|---|---|
| Multi-user (default) | nothing | People sign in with local accounts or OIDC. The sign-in page has no navigation. |
| Single-user | `MAVIO_AUTH_MODE=single` (server) and `NEXT_PUBLIC_MAVIO_AUTH_MODE=single` (web) | No sign-in; you act as owner. The server binds to `127.0.0.1` unless `MAVIO_HTTP_HOST` is set. |

To sign in with Google limited to your Workspace, uncomment the `auth.oidc` block in `mavio.config.yaml`:

```yaml
auth:
  oidc:
    providers:
      - id: google
        issuer: https://accounts.google.com
        clientId: ${GOOGLE_CLIENT_ID}
        clientSecretRef: env:GOOGLE_CLIENT_SECRET
        redirectUri: http://localhost:4000/auth/google/callback
        policy:
          allowedDomains: [acme.com]
          requireHostedDomain: true   # rejects personal gmail.com accounts
          defaultRole: viewer
    admins:                           # only place admin roles come from
      - email: you@acme.com
        role: owner
```

The rules are in [ADR-031](docs/architecture/adr/ADR-031-domain-restricted-oidc.md).

## Documentation

| Guide | Covers |
|---|---|
| [INSTALL](docs/INSTALL.md) | Local, Docker Compose, Helm, Kubernetes |
| [USAGE](docs/USAGE.md) | Import, route, invoke, observe |
| [CONFIGURATION](docs/CONFIGURATION.md) | `mavio.config.yaml` and every environment variable |
| [API](docs/API.md) | MCP endpoint, admin API, Space API |
| [SPACE](docs/SPACE.md) | Calling tools from regular apps: OAuth, REST, TypeScript client |
| [CLI](docs/CLI.md) | `mavio` command reference |
| [DEPLOYMENT](docs/DEPLOYMENT.md) | Sizing, HA topology, Helm values |
| [UPSTREAM_AUTH](docs/UPSTREAM_AUTH.md) | Per-user upstream OAuth vault |
| [Architecture](docs/architecture/mavio-mcp-architecture.md) · [ADRs](docs/architecture/adr/README.md) | Design and decisions |

The docs website at **[mavio-docs.vercel.app](https://viantonugroho11.github.io/Mavio-MCP/)** is built from [`apps/docs`](apps/docs).

## Project layout

```
apps/
  server/     NestJS: MCP router, admin API, OAuth, Space gateway
  web/        Next.js console
  cli/        `mavio` command line
  docs/       documentation website
packages/
  core/       domain types and errors (no I/O)
  registry/   Postgres repositories and migrations
  rbac/ rbac-opa/            policy engines
  import-openapi/ import-sql/ import-graphql/ import-mcp/
  transport/ upstream-auth/ cache/ config/ observability/ plugin/ sdk/ marketplace/
deploy/       Dockerfile, Helm chart, Kubernetes manifests
```

Domain logic lives in `packages/core`; adapters sit at the edge ([ADR-006](docs/architecture/adr/ADR-006-clean-architecture-interface-first.md)).

## Roadmap

Shipped through v1.5: importers, Streamable HTTP, RBAC with OPA/Cedar, upstream OAuth vault, Trace Inspector, Mavio Space and domain-restricted sign-in.

Next:
- Batch and compose meta-tools, and a per-user tool surface (ADR-029)
- Sign-in methods page and policy overrides in the console (ADR-031)
- Usage metering and quotas per principal, tool and app
- Contract tests generated from recorded traces

Proposed designs are tracked as [ADRs](docs/architecture/adr/README.md) with status *Proposed*.

## Contributing

Contributions are welcome. Read **[CONTRIBUTING.md](CONTRIBUTING.md)** first.

- Write an ADR for anything architectural ([template](docs/architecture/adr/ADR-000-template.md)).
- Use [Conventional Commits](https://www.conventionalcommits.org): `feat(scope): …`, `fix(scope): …`.
- Run `pnpm test` before opening a pull request.
- Sign off your commits (DCO); there is no CLA.

## Security

Report vulnerabilities privately as described in **[SECURITY.md](SECURITY.md)**. Do not open public issues for security problems.

## License

[Apache License 2.0](LICENSE)
