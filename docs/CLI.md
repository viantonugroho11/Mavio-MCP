# CLI reference — `mavio`

`mavio` wraps the admin HTTP API. Build once with `pnpm build`, then invoke `node apps/cli/dist/index.js …` or add an alias:

```bash
alias mavio="node $(pwd)/apps/cli/dist/index.js"
```

Every subcommand accepts:

```
--api <url>   Mavio admin API base URL (default: http://localhost:4000)
--key <key>   Admin API key (or env MAVIO_ADMIN_API_KEY)
```

## Commands

### `mavio init`

Scaffold a `mavio.config.yaml` in the current directory.

### `mavio serve`

Start the server directly from the CLI (equivalent to `pnpm --filter @mavio/server start`).

```
-c, --config <path>   Path to mavio.config.yaml   (default: ./mavio.config.yaml)
-p, --port <port>     HTTP port                   (default: 4000)
```

### `mavio servers`

```bash
mavio servers list
mavio servers get <id>
mavio servers rm  <id>
```

### `mavio import openapi`

```
--id <serverId>          Required
--url  <url>             OpenAPI document URL
--path <file>            OpenAPI document local path
--base-url <url>         Override baseUrl if spec has no servers[]
--workspace <ws>         (default: default)
--project <proj>         (default: sandbox)
```

Example:

```bash
mavio import openapi --id petstore \
  --url https://petstore3.swagger.io/api/v3/openapi.json
```

### `mavio import sql`

```
--id <serverId>
--dialect <postgres|mysql|sqlite>   Default: postgres
--dsn <postgres://… | mysql://… | sqlite:///path>
--tables <a,b,c>         Comma-separated allowlist (default: all)
--read-only              Read-only mode (default: true)
--workspace <ws>
--project <proj>
```

### `mavio import mongodb`

```
--id <serverId>
--uri <mongodb://…>
--database <db>          Default: from uri
--collections <a,b,c>    Comma-separated allowlist (default: all)
```

### `mavio import redis`

```
--id <serverId>
--url <redis://…>
```

### `mavio import kafka`

```
--id <serverId>
--brokers <host:port,…>
--topics <a,b,c>         Comma-separated topic allowlist (default: all)
```

### `mavio import graphql`

```
--id <serverId>
--endpoint <url>
--auth <secret://ENV>    Bearer secret ref
--selection-depth <n>    Depth for leaf-select (default: 2, max: 4)
```

### `mavio import mcp`

Mirror an existing MCP server.

```
--id <serverId>
--stdio <cmd>            Space-separated argv
--http  <url>            HTTP transport base URL
--sse   <url>            SSE transport URL
--name  <name>           Display name
--auth  <secret://ENV>   Bearer for http/sse
```

Exactly one of `--stdio`, `--http`, `--sse`.

### `mavio bridge`

Serve a stdio MCP server over Streamable HTTP. Needs no Mavio server, database or Redis.

```bash
mavio bridge -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

```
-p, --port <port>   Default 4100
--host <host>       Default 127.0.0.1
--token <token>     Require this bearer token (or set MAVIO_BRIDGE_TOKEN)
```

Clients connect to `http://127.0.0.1:4100/mcp`. Each client session gets its own process. The server sees your shell's environment without the `MAVIO_*` variables.
Set a token before listening on another address: anyone who can reach the port can use the server.

### `mavio plugin`

```bash
mavio plugin list
mavio plugin enable  <name>
mavio plugin disable <name>
```

### `mavio rbac`

Principals + keys + assignments.

```bash
mavio rbac principals:create \
  --type service --name ci-runner --workspace default

mavio rbac keys:issue --principal <id>

mavio rbac assign \
  --principal <id> --role invoker \
  --workspace default --server petstore
```

Flags:

```
--type <user|service>
--name <displayName>
--workspace <ws>
--project <proj>
--server <serverId>
```

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | HTTP error from admin API (message printed to stderr) |
| 2 | Argument validation error |

## Environment

- `MAVIO_ADMIN_API_KEY` — used when `--key` omitted.
- `MAVIO_API_URL` — used when `--api` omitted (planned, currently the flag default is hard-coded).
