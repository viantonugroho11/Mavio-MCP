# ADR-033: Built-in tools (`mavio-builtin`)

**Status:** Accepted (partially implemented; see Implementation status)
**Date:** 2026-12-06
**Deciders:** Platform Architecture, Security
**Relates:** ADR-008, ADR-016, ADR-020, ADR-021, ADR-029

## Context
Every tool Mavio serves today comes from something the user imports: an
OpenAPI spec, a database, a GraphQL endpoint or another MCP server. A fresh
install therefore has zero tools, and common needs (fetch a URL, read a file,
look at a web page, publish a file) each require finding, running and importing
a separate MCP server.

Users want a set of default tools that work right after `mavio up`.

Those tools are also the most dangerous kind: they reach the network, the
filesystem and a browser from inside the gateway. Any design must keep them
behind the same checks as imported tools and off unless someone turns them on.

## Decision

### One virtual server, `mavio-builtin`
Built-in tools are served by an in-process server registered at boot with id
`mavio-builtin`. Tools are named `mavio-builtin.<tool>` like any other server.
Calls go through `RouterService.callTool`, so RBAC (4 scopes, OPA/Cedar),
effect labels, rate limits, result size cap, audit (ADR-016) and traces
(ADR-020) apply unchanged. No tool bypasses the router.

The server is not stored as an import and needs no approval (ADR-021); its
tool list comes from config. It shows in the console as a server with a
"Built in" source label.

### Off by default, enabled per tool
```yaml
builtin:
  enabled: false            # master switch
  tools:
    http_fetch:
      enabled: true
      allowHosts: [api.github.com, "*.example.com"]
      maxBytes: 1048576
    file_read:
      enabled: true
      root: /data/mavio-files   # every path is resolved inside this folder
    file_write:
      enabled: false
      root: /data/mavio-files
    browser:
      enabled: false
      allowHosts: [docs.example.com]
    deploy_file:
      enabled: false
      target: local                # or s3://bucket/prefix
```
Config lives in YAML only; the admin API can read it but not change it, the same
rule as YAML OIDC providers (ADR-031). A tool that is not enabled is not listed
and returns `TOOL_NOT_FOUND`.

### First tool set
| Tool | Effect | Does | Guardrails |
|---|---|---|---|
| `http_fetch` | read | GET/HEAD a URL, return status, headers, text body | `allowHosts` required; blocks private, loopback and link-local IPs after DNS resolution (SSRF); no redirects to blocked hosts; `maxBytes` cap |
| `file_read` | read | Read or list files | Paths resolved and checked to stay inside `root`; symlinks out of `root` rejected; size cap |
| `file_write` | write | Create or replace a file | Same `root` checks; no delete; size cap |
| `browser` | read | Open a page headless, return readable text and optional screenshot | Separate image `mavio-browser` (Playwright + Chromium) reached over MCP; same `allowHosts` and SSRF checks; no downloads, no form submit; timeout |
| `deploy_file` | destructive | Publish one file to the configured target and return its URL | Needs admin approval per call (ADR-021 flow); target fixed in YAML, not chosen by the caller; caller picks only a relative path under it |
| `time` | read | Current time and timezone conversion | none needed |

### Where files live
| Place | Path | Used by |
|---|---|---|
| Host | `~/.mavio/files` (under `MAVIO_HOME`) | created by `mavio init` / `mavio up`, mode 0700 |
| Server container | `/data/mavio-files` | bind mount of the host folder, written by the CLI's compose file |
| Published files | `/data/mavio-files/public` | `deploy_file` with target `local` |

`file_read` and `file_write` default to `root: /data/mavio-files`. With the
native runtime the server uses `~/.mavio/files` directly.

### `deploy_file` targets
| Target | Writes to | URL returned |
|---|---|---|
| `local` (default) | `/data/mavio-files/public/<path>` | `locked`: `<server>/files/<path>` with a signed link; `open`: `<sites>/<path>` |
| `s3://bucket/prefix` | object storage, credentials from `env:`/vault refs | the object URL or a presigned URL |

### Visibility: locked or open
`deploy_file` takes `visibility: "locked" | "open"` (default `locked`, and
`builtin.tools.deploy_file.allowOpen: false` forbids `open` entirely). A file
can be switched later from the console or with `mavio files lock|open <path>`;
both are audited.

| Visibility | Who can read | How it is served |
|---|---|---|
| `locked` | Signed-in users with `files.read` on the workspace, API keys, or holders of a signed link (`?sig=…&exp=…`, HMAC over path and expiry, default 24 h, `linkTtl`) | `GET /files/<path>` on the API origin, always `Content-Disposition: attachment` except images, PDF and plain text; `X-Content-Type-Options: nosniff` |
| `open` | Anyone with the URL | The **sites origin**, rendered in the browser like a normal web page, so `index.html` with its CSS, JS and images works as a site |

### Sites origin
Open files never share an origin with the console or the API. If they did,
script in an uploaded page could call the admin API with the viewer's cookie.

- The server listens on a second port, `MAVIO_SITES_PORT` (default 4100), that
  serves only `/data/mavio-files/public` and nothing else: no API routes, no
  cookies read or set, no CORS.
- Production sets `MAVIO_SITES_URL` to a separate host, for example
  `https://sites.mavio.example`; a different registrable domain is best, a
  sibling subdomain is the minimum. `mavio up` publishes it at
  `http://localhost:4100`, which is a different origin from `:3000` and `:4000`.
- Every response carries `Content-Security-Policy: sandbox allow-scripts
  allow-forms allow-popups` (no `allow-same-origin`), so even on a shared
  parent domain the page runs in an opaque origin and cannot read cookies.
- Paths map to folders: `deploy_file` with `path: demo/index.html` is served at
  `<sites>/demo/`. Directory listing is off.
- Size and count caps per workspace (`maxSiteBytes`, default 50 MB) stop the
  sites origin becoming free hosting.

Overwriting an existing path keeps the old file as `<path>.<timestamp>`; the
audit entry records both, plus any visibility change.

Later candidates, not in this ADR: `sql_query` on a configured read-only DSN,
`shell` (rejected for now, see Options), email/Slack send.

### Where the code lives
- `packages/builtin`: tool definitions, input schemas (zod), guards
  (`resolveInsideRoot`, `assertPublicAddress`), no Nest dependency.
- `apps/server`: `BuiltinServerProvider` registers `mavio-builtin` with the
  router when `builtin.enabled` is true.
- `deploy/docker/browser.Dockerfile`: optional browser sidecar. `mavio up
  --with-browser` adds it to the compose file; the server talks to it as a
  normal MCP upstream, so the main image stays small.

### Defaults for single-user mode
`mavio up --single-user` turns on `file_read` and `file_write` rooted at
`~/.mavio/files`, and `time`. `http_fetch` stays off until hosts are
listed, since an empty allow-list is never treated as "all hosts". Everything
else stays off.

## Options Considered

### Option A: In-process virtual server, off by default (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Medium: one package, one provider, one optional image |
| Security | All calls through existing RBAC, audit, approval; per-tool opt-in |
| User effort | Edit YAML, restart |
| Reversibility | High: disable the switch |

### Option B: Ship a curated list of third-party MCP servers in the marketplace
**Pros:** no new code in the gateway. **Cons:** each one is a separate process
with its own auth and quality; guardrails (SSRF, path root) not under our
control; still several steps to install.

### Option C: Built-in tools including `shell`
**Pros:** maximum power. **Cons:** a shell in a multi-user gateway is remote
code execution for anyone with the role; sandboxing it well is its own
project. Rejected for now.

## Trade-off Analysis
A gives working tools after one config change while keeping every call behind
the checks Mavio already has. B moves the risk to code we don't control. C is
too much risk for the value.

## Consequences
- **Easier:** useful tools right after install; no extra MCP server to run for
  fetch and files.
- **Harder:** Mavio now owns security-sensitive code (SSRF guard, path
  checks, browser sandbox) and must test it as such.
- **Security:** every tool off by default; `deploy_file` destructive with
  approval; network tools need an allow-list; browser isolated in its own
  container.

## Implementation status (2026-12-23)
Fetch, files, browser and deploy tools shipped with names and storage that differ from the design; `docs/FEATURES.md` lists the real ones. The browser fetches pages without JavaScript; there is no browser sidecar.

## Action Items
1. [x] `packages/builtin` with guards and tests (SSRF, path escape, symlink, size caps).
2. [x] Config schema `builtin.*` and `BuiltinServerProvider`; `mavio-builtin` in router and console.
3. [x] `http_fetch`, `file_read`, `file_write`, `time`.
4. [ ] `deploy_file` with per-call approval; `local` target, `locked`/`open` visibility, `GET /files/*` with signed links, sites origin on its own port with sandbox CSP; `s3` target.
5. [ ] CLI: create `~/.mavio/files`, mount it at `/data/mavio-files` in the compose file.
6. [ ] Browser sidecar image and `mavio up --with-browser`.
7. [ ] Docs: CONFIGURATION, FEATURES, security notes.
