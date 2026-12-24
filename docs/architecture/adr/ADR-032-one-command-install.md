# ADR-032: One-command install and the `mavio` CLI

**Status:** Accepted (partially implemented; see Implementation status)
**Date:** 2026-11-30
**Deciders:** Platform Architecture, Developer Experience
**Relates:** ADR-004, ADR-007, ADR-012

## Context
Running Mavio today takes about ten steps: clone the repo, `pnpm install`,
`pnpm build`, `docker compose up`, copy `.env`, export it, run migrations,
copy the config, start the server with `pnpm --filter`, and call the CLI as
`node apps/cli/dist/index.js`. Every step needs the source tree and pnpm.

Problems:
1. **No published artifacts.** No container images, no npm package, no
   binaries. `@mavio/cli` is `private` and imports workspace packages.
2. **`mavio serve` only works inside the repo.** It spawns
   `../../../server/dist/main.js` relative to the CLI.
3. **Migrations are a separate manual step**, so a fresh install or an
   upgrade fails until someone runs them.
4. **Secrets are hand-made.** `.env.example` ships fixed passwords and no
   generated admin key.

Goal: a user who has never seen the repo runs **one install command and one
start command**, then uses `mavio <command>` for everything else.

## Decision

### Install
Two ways to get the `mavio` command. Both install the same CLI version.

| Method | Command | Needs |
|---|---|---|
| npm | `npm i -g mavio-mcp` (or `npx mavio-mcp up`) | Node ≥ 22.19 |
| Script | `curl -fsSL https://raw.githubusercontent.com/viantonugroho11/Mavio-MCP/main/install.sh \| sh` | nothing (macOS, Linux; x64, arm64) |

- **npm package `mavio-mcp`** (the `@mavio` scope is not ours). Bundled with tsup so internal `@mavio/*`
  packages are inlined; only real third-party dependencies remain.
- **Binaries.** Built per platform with Node single executable applications
  (`node --experimental-sea-config`), attached to each GitHub Release with a
  `SHA256SUMS` file. `install.sh` detects OS and arch, downloads the binary
  and checksum, **verifies the checksum before installing**, and puts it in
  `~/.mavio/bin` (or `/usr/local/bin` with `--global`). It prints the line to
  add to `PATH`; it never edits shell profiles on its own.
- Windows: npm only in this ADR.

### Start: `mavio up`
`mavio up` picks a runtime:

| Runtime | Chosen when | What runs |
|---|---|---|
| **docker** (default when Docker is available) | `docker compose version` succeeds, or `--runtime docker` | Postgres, Redis, `ghcr.io/viantonugroho11/mavio-server`, `ghcr.io/viantonugroho11/mavio-web` |
| **native** | no Docker, or `--runtime native` | Server and web run as Node processes; Postgres and Redis come from `--db-url` / `--redis-url` (or `MAVIO_DB_URL` / `MAVIO_REDIS_URL`) |

Native mode does not install Postgres or Redis. If neither URL is given and
Docker is missing, `mavio up` stops with a message that says exactly what to
provide.

Native mode needs the server and web builds. They are **not** inside the CLI
package: on first `mavio up --runtime native`, the CLI downloads
`mavio-server-<version>.tgz` and `mavio-web-<version>.tgz` from the matching
GitHub Release, verifies them against `SHA256SUMS`, and unpacks them under
`~/.mavio/runtime/<version>`. The CLI version decides the server version, so
the two never drift.

### State directory `~/.mavio` (override with `MAVIO_HOME`)
```
~/.mavio/
  mavio.config.yaml     # created by `mavio init` / first `mavio up`
  .env                  # generated secrets, mode 0600
  compose.yaml          # docker runtime only, written by the CLI
  runtime/<version>/    # native runtime only
  logs/                 # native runtime only
```
- First run generates the Postgres password, the admin API key and
  `MAVIO_SESSION_SECRET` with a CSPRNG and writes them to `.env` (0600). The
  admin key is printed once, with a note on where it is stored.
- Docker runtime binds Postgres and Redis to `127.0.0.1` only, and does not
  publish their ports unless `--expose-db` is passed.
- A project folder can still hold its own `mavio.config.yaml`; `--config`
  or a config in the current directory wins over `~/.mavio`.

### Migrations run on start
The server runs pending migrations at boot before it listens, guarded by a
Postgres advisory lock so several replicas starting together migrate once.
`MAVIO_AUTO_MIGRATE=false` turns it off for teams that migrate in a pipeline;
`mavio migrate` runs them by hand.

### Command set
| Command | Does |
|---|---|
| `mavio up [--runtime docker\|native] [--single-user] [--port 4000] [--web-port 3000]` | Start everything; waits for `/readyz`; prints URLs and next steps |
| `mavio down [--volumes]` | Stop; `--volumes` also deletes data (asks to confirm) |
| `mavio status` | What is running, versions, URLs, health |
| `mavio logs [server\|web\|db\|redis] [-f]` | Logs |
| `mavio open` | Open the console in the browser |
| `mavio upgrade` | Pull the images or runtime for the CLI's version; restart |
| `mavio init` | Write config and secrets without starting |
| `mavio config path\|edit` | Show or open the config |
| `mavio doctor` | Check Docker, Node, ports, DB/Redis reachability, versions |
| `mavio import …`, `mavio servers …`, `mavio rbac …`, `mavio upstream …`, `mavio plugin …` | Unchanged; they now talk to the running server over HTTP with the admin key from `~/.mavio/.env`, so they work outside the repo |
| `mavio version` | CLI version, server version, runtime |

`mavio up --single-user` sets `MAVIO_AUTH_MODE=single` for both server and
web, so a person on a laptop gets a working console with no sign-in.

### Release pipeline (on tag `v*`)
1. Build and test (existing CI).
2. Push multi-arch images `mavio-server` and `mavio-web` to GHCR, tagged
   `<version>` and `latest`.
3. Build SEA binaries for darwin-arm64, darwin-x64, linux-x64, linux-arm64;
   build the server and web tarballs; write `SHA256SUMS`; attach all to the
   GitHub Release.
4. Publish `mavio-mcp` to npm with provenance.

### After this ADR the README quick start becomes
```bash
npm i -g mavio-mcp          # or: curl -fsSL …/install.sh | sh
mavio up                     # console http://localhost:3000, MCP http://localhost:4000/mcp
mavio import openapi --id petstore --url https://petstore3.swagger.io/api/v3/openapi.json
```
Building from source stays documented in CONTRIBUTING.md.

## Options Considered

### Option A: CLI as the single entry point, Docker or native runtime (chosen)
| Dimension | Assessment |
|---|---|
| Complexity | Medium: bundling, release workflow, new commands |
| User effort | Two commands to a running system |
| Cost | GHCR and npm are free for public projects |
| Reversibility | High: source install keeps working |

### Option B: Docker Compose file only (`curl compose.yaml && docker compose up`)
**Pros:** smallest change. **Cons:** no `mavio` command outside Docker,
secrets still hand-made, no native path.

### Option C: Bundle the server inside the npm package
**Pros:** native mode works offline after install. **Cons:** the CLI download
grows by the whole server and Next.js build; every CLI user pays for it even
when using Docker.

## Trade-off Analysis
A gives one command surface for both runtimes and keeps the CLI small by
fetching the runtime on demand. B is a good first step but does not deliver
`mavio <args>` without pnpm. C makes the common Docker path heavier.

## Consequences
- **Easier:** install in one line; no repo or pnpm needed; upgrades with
  `mavio upgrade`; migrations never forgotten.
- **Harder:** a release now publishes to GHCR, npm and GitHub Releases;
  a failed publish step needs a re-run. npm trusts `release.yml`
  itself (trusted publishing); an `NPM_TOKEN` secret is only a fallback.
- **Behavior change:** CLI commands other than `init`/`up`/`doctor` call the
  server over HTTP instead of opening the database directly.
- **Security:** curl-to-shell is opt-in and verified by checksum; npm
  publishes with provenance.

## Implementation status (2026-12-23)
The Docker runtime, binaries and `install.sh` shipped. npm publishing works since v1.15.0. The native runtime is open.

## Action Items
1. [x] Server: auto-migrate on boot with advisory lock; `MAVIO_AUTO_MIGRATE`.
2. [x] Dockerfiles for server and web; release workflow pushing multi-arch images to GHCR.
3. [x] CLI bundling with tsup; drop `private`; `mavio version`.
4. [x] `~/.mavio` home, secret generation, `mavio init` rewrite.
5. [x] `mavio up/down/status/logs/open/doctor` for the docker runtime.
6. [ ] Native runtime: release tarballs, download + checksum, process supervisor, logs.
7. [ ] Existing commands switched to HTTP with the stored admin key.
8. [x] SEA binaries, `SHA256SUMS`, `install.sh`; npm publish with provenance.
9. [ ] README quick start, docs/INSTALL.md, CONTRIBUTING.md (build from source).
