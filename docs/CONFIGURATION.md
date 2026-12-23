# Configuration

Two sources of truth:

1. **`mavio.config.yaml`** — Postgres/Redis URLs, router tuning. Loaded once at boot via `@mavio/config`.
2. **Environment variables** — everything security-sensitive and every feature flag.

## mavio.config.yaml

Minimum:

```yaml
version: 1
mavio: {}
database:
  url: postgres://mavio:mavio@localhost:5432/mavio
cache:
  url: redis://localhost:6379
auth: {}
```

Optional keys:

```yaml
router:
  toolSurface: flat             # flat | meta | auto, see below
  metaThreshold: 64             # auto: use meta above this many visible tools
  toolSurfaceByPrincipal:       # overrides toolSurface by principal id
    ci-runner: meta
  circuitBreaker:
    failureThreshold: 5
    resetMs: 30000
    halfOpenMaxCalls: 1
  stdio:
    idleMs: 300000              # stop a server process unused for this long
    maxProcesses: 32
    callTimeoutMs: 300000

events:                         # brokers for event routes
  consumerPrefix: mavio         # must differ between Mavio installations on one broker
  kafka:
    brokers: [kafka:9092]
    ssl: true
    sasl: { mechanism: scram-sha-512, username: mavio, password: "${KAFKA_PASSWORD}" }
  nats:
    servers: [nats://nats:4222]
    token: ${NATS_TOKEN}        # or user and pass, or credsFile
    jetstream: true             # false reads plain subjects and can lose messages

plugins:
  config:
    "@mavio-plugin/example": { region: eu }   # handed to the plugin when it starts

audit:
  retentionDays: 90             # audit log; 0 keeps everything
trace:
  retentionDays: 7              # tool-call traces; 0 keeps everything
```

`toolSurface` sets what `tools/list` returns. `flat` lists every tool. `meta` lists four `mavio_*` tools that search for and run
the others, which keeps large catalogs out of the client's context. `auto` picks `meta` for callers who can use
more than `metaThreshold` tools. The choice stays the same for a whole session. Calling a tool by name works in every mode.

The server deletes older audit rows and traces every hour, along with Space codes and tokens that
expired more than a day ago. With several replicas, one runs the job at a time.

### Stdio servers

A stdio server keeps running between calls. By default each MCP session gets its own process; a call outside a session starts one
just for that call. Set `mode: shared` in the server's transport to use one process for everyone, only if the server keeps no state.

The process receives a short list of ordinary variables, such as `PATH`, `HOME` and the locale, plus the `env` of its transport. To pass on more
of the server's own variables, name them in `MAVIO_STDIO_INHERIT_ENV`.

## Environment variables

### Core

| Var | Default | Purpose |
|---|---|---|
| `MAVIO_HTTP_PORT` | `4000` | HTTP listen port (router + admin API). |
| `MAVIO_CONFIG_PATH` | `./mavio.config.yaml` | Path to config YAML. |
| `MAVIO_ADMIN_API_KEY` | *unset* | Bearer token with full access to `/api/*` and `/mcp`. Unset = no admin key; other sign-in methods still work. **Set in production.** |
| `MAVIO_DEV_OPEN` | *unset* | Local development only. `1` gives requests without a credential full access and binds to `127.0.0.1`. Ignored when `MAVIO_ADMIN_API_KEY` is set. |
| `MAVIO_STDIO_INHERIT_ENV` | *unset* | Comma-separated names of variables that stdio servers may also see. |
| `MAVIO_REGION` | *unset* | Region name; scopes Redis cache keys and filters router server list. |

### Mavio Space

See [SPACE.md](SPACE.md) for `MAVIO_SPACE_*`.

### Registry — external discovery

| Var | Default | Purpose |
|---|---|---|
| `MAVIO_EXTERNAL_REGISTRY` | *unset* | `etcd` or `consul` to enable. |
| `MAVIO_EXTERNAL_REGISTRY_ENDPOINT` | — | Required when enabled. |
| `MAVIO_EXTERNAL_REGISTRY_PREFIX` | `/mavio/servers/` (etcd), `mavio/servers` (consul) | KV prefix. |
| `MAVIO_EXTERNAL_REGISTRY_TOKEN` | *unset* | etcd bearer or Consul ACL token. |
| `MAVIO_EXTERNAL_REGISTRY_DC` | *unset* | Consul datacenter. |
| `MAVIO_EXTERNAL_REGISTRY_INTERVAL_MS` | `30000` | Poll interval. |

### RBAC engine

| Var | Default | Purpose |
|---|---|---|
| `MAVIO_RBAC_ENGINE` | `builtin` | `builtin` · `opa` · `cedar`. |
| `MAVIO_RBAC_ENGINE_URL` | — | Required for `opa` / `cedar`. |
| `MAVIO_RBAC_ENGINE_TOKEN` | *unset* | Optional bearer. |

### Federated identity

| Var | Default | Purpose |
|---|---|---|
| `MAVIO_TRUSTED_PROXY_ENABLED` | `0` | `1` enables `X-Auth-*` header trust. **Only set behind a validating proxy.** |
| `MAVIO_MTLS_ENABLED` | `0` | `1` reads `req.socket.getPeerCertificate()`. Needs HTTPS server with `requestCert: true`. |
| `MAVIO_MTLS_WORKSPACE` | `default` | Workspace stamped on mTLS-derived principals. |

### Observability

| Var | Default | Purpose |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | *unset* | Enables OTLP HTTP exporter. |
| `OTEL_SERVICE_NAME` | `mavio-mcp-server` | Passed through to Otel resource. |
| `MAVIO_OTEL_DEBUG` | `0` | `1` also emits spans to stdout. |

### Marketplace

| Var | Default | Purpose |
|---|---|---|
| `MAVIO_MARKETPLACE_URL` | *unset* | Enables `/api/marketplace`. |
| `MAVIO_MARKETPLACE_PUBKEY_PEM` | *unset* | Ed25519 PEM public key for signature verification. |

### Secret references

Any `secretRef: "secret://ENV_NAME"` in `mavio.config.yaml` or import calls resolves to `process.env.ENV_NAME` at dispatch. Rotate a secret by updating the env; no restart required for new incoming calls.

## Server descriptor metadata

`ServerDescriptor.metadata` accepts:

| Field | Type | Purpose |
|---|---|---|
| `region` | string | Restricts router to serve this only when `MAVIO_REGION` matches. |
| `rateLimitRpm` | number | Per-server RPM budget applied per `(server, principal)`. |
| `resources` | object | Set with `PUT /api/servers/:id/resources`. |
| Any user field | any | Round-tripped as-is; use freely for your ops tooling. |

## Precedence

1. Env var
2. `mavio.config.yaml`
3. Compile-time default

Env always wins.
