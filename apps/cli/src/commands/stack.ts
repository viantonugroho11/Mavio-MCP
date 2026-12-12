import { spawn, spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { createInterface } from "node:readline/promises";
import type { Command } from "commander";
import kleur from "kleur";
import { ensureHome, mavioHome, paths, readHomeEnv, writeHomeEnv, type EnvMap } from "../home.js";
import { CLI_VERSION } from "../version.js";

const PROJECT = "mavio";
const IMAGE_REPO = process.env.MAVIO_IMAGE_REPO ?? "ghcr.io/viantonugroho11";

/** Compose file for the docker runtime. Values come from `~/.mavio/.env` at `up` time. */
export function composeFile(): string {
  return `# Written by \`mavio up\`; regenerated on every run. Edit ~/.mavio/.env instead.
name: ${PROJECT}
services:
  postgres:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: mavio
      POSTGRES_PASSWORD: \${MAVIO_PG_PASSWORD:?}
      POSTGRES_DB: mavio
    volumes:
      - pg-data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U mavio"]
      interval: 3s
      timeout: 3s
      retries: 20

  redis:
    image: redis:7-alpine
    restart: unless-stopped
    command: ["redis-server", "--appendonly", "yes"]
    volumes:
      - redis-data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 3s
      timeout: 3s
      retries: 20

  server:
    image: \${MAVIO_SERVER_IMAGE:?}
    restart: unless-stopped
    env_file: [.env]
    environment:
      MAVIO_DB_URL: postgres://mavio:\${MAVIO_PG_PASSWORD}@postgres:5432/mavio
      MAVIO_REDIS_URL: redis://redis:6379
      MAVIO_CONFIG_PATH: /etc/mavio/mavio.config.yaml
      MAVIO_HTTP_HOST: 0.0.0.0
      MAVIO_HTTP_PORT: "4000"
      MAVIO_WEB_URL: http://localhost:\${MAVIO_WEB_PORT}
      MAVIO_TRUSTED_ORIGINS: http://localhost:\${MAVIO_WEB_PORT}
    volumes:
      - ./mavio.config.yaml:/etc/mavio/mavio.config.yaml:ro
    ports:
      - "127.0.0.1:\${MAVIO_PORT}:4000"
    depends_on:
      postgres: { condition: service_healthy }
      redis: { condition: service_healthy }

  web:
    image: \${MAVIO_WEB_IMAGE:?}
    restart: unless-stopped
    environment:
      MAVIO_API_URL: http://localhost:\${MAVIO_PORT}
      MAVIO_INTERNAL_API_URL: http://server:4000
      MAVIO_AUTH_MODE: \${MAVIO_AUTH_MODE}
    ports:
      - "127.0.0.1:\${MAVIO_WEB_PORT}:3000"
    depends_on:
      - server

volumes:
  pg-data:
  redis-data:
`;
}

function images(env: EnvMap): { server: string; web: string } {
  const tag = env.MAVIO_IMAGE_TAG ?? process.env.MAVIO_IMAGE_TAG ?? CLI_VERSION;
  return {
    server: process.env.MAVIO_SERVER_IMAGE ?? `${IMAGE_REPO}/mavio-server:${tag}`,
    web: process.env.MAVIO_WEB_IMAGE ?? `${IMAGE_REPO}/mavio-web:${tag}`,
  };
}

function dockerAvailable(): boolean {
  const r = spawnSync("docker", ["compose", "version"], { stdio: "ignore" });
  return r.status === 0;
}

/** Run `docker compose` against ~/.mavio with the image names filled in. */
function compose(args: string[], env: EnvMap, opts: { quiet?: boolean } = {}): Promise<number> {
  const { server, web } = images(env);
  return new Promise((resolve) => {
    const child = spawn("docker", ["compose", "-p", PROJECT, "-f", paths.compose(), ...args], {
      cwd: mavioHome(),
      stdio: opts.quiet ? ["ignore", "ignore", "inherit"] : "inherit",
      env: { ...process.env, ...env, MAVIO_SERVER_IMAGE: server, MAVIO_WEB_IMAGE: web },
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(127));
  });
}

async function waitReady(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return false;
}

function canBind(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once("error", (err: NodeJS.ErrnoException) => resolve(err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT"));
    srv.listen({ port, host, exclusive: true }, () => srv.close(() => resolve(true)));
  });
}

/**
 * Free on every address a browser may use for "localhost". Checking only
 * 127.0.0.1 misses a server on ::1 or *, which then answers http://localhost
 * instead of Mavio.
 */
async function portFree(port: number): Promise<boolean> {
  for (const host of ["127.0.0.1", "::1", "0.0.0.0", "::"]) {
    if (!(await canBind(port, host))) return false;
  }
  return true;
}

function requireDocker(): void {
  if (dockerAvailable()) return;
  console.error(kleur.red("Docker with Compose v2 is required for `mavio up`."));
  console.error("Install Docker Desktop (macOS, Windows) or Docker Engine + the compose plugin (Linux), then run `mavio doctor`.");
  process.exit(1);
}

function openUrl(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
}

export function registerStack(program: Command): void {
  program
    .command("up")
    .description("Start Mavio (Postgres, Redis, server and console) with Docker")
    .option("--single-user", "no sign-in; you act as the owner")
    .option("--multi-user", "people sign in (default)")
    .option("--port <port>", "API and MCP port")
    .option("--web-port <port>", "console port")
    .option("--no-open", "do not open the console in a browser")
    .action(async (opts: { singleUser?: boolean; multiUser?: boolean; port?: string; webPort?: string; open: boolean }) => {
      requireDocker();
      const { env: initial, createdEnv } = await ensureHome();
      const env = { ...initial };
      if (opts.singleUser) env.MAVIO_AUTH_MODE = "single";
      if (opts.multiUser) env.MAVIO_AUTH_MODE = "multi";
      if (opts.port) env.MAVIO_PORT = String(Number(opts.port));
      if (opts.webPort) env.MAVIO_WEB_PORT = String(Number(opts.webPort));
      await writeHomeEnv(env);
      await writeFile(paths.compose(), composeFile(), { mode: 0o600 });

      // Ports only matter when our stack is not already the one holding them.
      const running = (await composeOutput(["ps", "-q", "server"], env)).trim() !== "";
      if (!running) {
        for (const [name, port] of [["MAVIO_PORT", env.MAVIO_PORT], ["MAVIO_WEB_PORT", env.MAVIO_WEB_PORT]] as const) {
          if (!(await portFree(Number(port)))) {
            console.error(kleur.red(`Port ${port} is in use.`), `Pick another with ${name === "MAVIO_PORT" ? "--port" : "--web-port"}.`);
            process.exit(1);
          }
        }
      }

      const { server, web } = images(env);
      console.log(kleur.dim(`images: ${server}, ${web}`));
      const code = await compose(["up", "-d", "--remove-orphans"], env);
      if (code !== 0) {
        console.error(kleur.red("docker compose up failed."), "See `mavio logs server`.");
        process.exit(code);
      }

      const api = `http://localhost:${env.MAVIO_PORT}`;
      const consoleUrl = `http://localhost:${env.MAVIO_WEB_PORT}`;
      process.stdout.write("Waiting for the server");
      const timer = setInterval(() => process.stdout.write("."), 2_000);
      const ready = await waitReady(`${api}/readyz`, 120_000);
      clearInterval(timer);
      process.stdout.write("\n");
      if (!ready) {
        console.error(kleur.red("The server did not become ready in 2 minutes."), "Run `mavio logs server`.");
        process.exit(1);
      }

      console.log(`${kleur.green("Mavio is running")} (${env.MAVIO_AUTH_MODE === "single" ? "single-user" : "multi-user"})\n`);
      console.log(`  Console   ${consoleUrl}`);
      console.log(`  MCP       ${api}/mcp`);
      console.log(`  Config    ${paths.config()}`);
      if (createdEnv) {
        console.log(`\n  Admin API key (also in ${paths.env()}):`);
        console.log(`  ${kleur.bold(env.MAVIO_ADMIN_API_KEY ?? "")}`);
      }
      console.log(`\nNext: ${kleur.cyan("mavio import openapi --id petstore --url https://petstore3.swagger.io/api/v3/openapi.json")}`);
      if (opts.open && process.stdout.isTTY) openUrl(consoleUrl);
    });

  program
    .command("down")
    .description("Stop Mavio")
    .option("--volumes", "also delete all data (database and cache)")
    .action(async (opts: { volumes?: boolean }) => {
      requireDocker();
      const env = await readHomeEnv();
      await writeFile(paths.compose(), composeFile(), { mode: 0o600 });
      if (opts.volumes) {
        if (!process.stdin.isTTY) {
          console.error(kleur.red("Refusing to delete data without a terminal to confirm."));
          process.exit(1);
        }
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        const answer = await rl.question(
          kleur.yellow("This permanently deletes the Mavio database and cache. Type `delete` to continue: "),
        );
        rl.close();
        if (answer.trim() !== "delete") {
          console.log("Nothing deleted.");
          return;
        }
      }
      process.exit(await compose(["down", ...(opts.volumes ? ["--volumes"] : [])], env));
    });

  program
    .command("status")
    .description("Show what is running and whether it is healthy")
    .action(async () => {
      requireDocker();
      const env = await readHomeEnv();
      if (Object.keys(env).length === 0) {
        console.log("Mavio is not set up yet. Run `mavio up`.");
        return;
      }
      await writeFile(paths.compose(), composeFile(), { mode: 0o600 });
      await compose(["ps"], env);
      const api = `http://localhost:${env.MAVIO_PORT ?? "4000"}`;
      try {
        const res = await fetch(`${api}/readyz`, { signal: AbortSignal.timeout(3_000) });
        const body = (await res.json()) as { checks?: Record<string, string> };
        console.log(`\nserver ${res.ok ? kleur.green("ready") : kleur.red("not ready")}`, body.checks ?? "");
      } catch {
        console.log(`\nserver ${kleur.red("not reachable")} at ${api}`);
      }
    });

  program
    .command("logs [service]")
    .description("Show logs: server, web, postgres or redis (default: all)")
    .option("-f, --follow", "keep streaming")
    .option("-n, --tail <lines>", "lines from the end", "200")
    .action(async (service: string | undefined, opts: { follow?: boolean; tail: string }) => {
      requireDocker();
      const env = await readHomeEnv();
      await writeFile(paths.compose(), composeFile(), { mode: 0o600 });
      const args = ["logs", "--tail", opts.tail, ...(opts.follow ? ["-f"] : []), ...(service ? [service] : [])];
      process.exit(await compose(args, env));
    });

  program
    .command("open")
    .description("Open the console in a browser")
    .action(async () => {
      const env = await readHomeEnv();
      openUrl(`http://localhost:${env.MAVIO_WEB_PORT ?? "3000"}`);
    });

  program
    .command("doctor")
    .description("Check that this machine can run Mavio")
    .action(async () => {
      const env = await readHomeEnv();
      const ok = (label: string, pass: boolean, hint = "") =>
        console.log(`${pass ? kleur.green("✓") : kleur.red("✗")} ${label}${!pass && hint ? kleur.dim(`  ${hint}`) : ""}`);
      const nodeMajor = Number(process.versions.node.split(".")[0]);
      ok(`Node ${process.versions.node}`, nodeMajor >= 22, "Node 22.19 or newer is required");
      const docker = dockerAvailable();
      ok("Docker Compose v2", docker, "install Docker Desktop or the docker compose plugin");
      if (docker) {
        const daemon = spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
        ok("Docker daemon running", daemon, "start Docker");
      }
      ok(`Mavio home ${mavioHome()}`, Object.keys(env).length > 0, "run `mavio up` or `mavio init`");
      const api = `http://localhost:${env.MAVIO_PORT ?? "4000"}`;
      let ready = false;
      try {
        ready = (await fetch(`${api}/readyz`, { signal: AbortSignal.timeout(2_000) })).ok;
      } catch {
        // not running
      }
      ok(`Server ready at ${api}`, ready, "run `mavio up`");
      console.log(kleur.dim(`mavio ${CLI_VERSION}`));
    });
}

function composeOutput(args: string[], env: EnvMap): Promise<string> {
  const { server, web } = images(env);
  return new Promise((resolve) => {
    const child = spawn("docker", ["compose", "-p", PROJECT, "-f", paths.compose(), ...args], {
      cwd: mavioHome(),
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, ...env, MAVIO_SERVER_IMAGE: server, MAVIO_WEB_IMAGE: web },
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("exit", () => resolve(out));
    child.on("error", () => resolve(""));
  });
}
