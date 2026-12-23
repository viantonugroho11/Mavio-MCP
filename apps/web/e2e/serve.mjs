// Starts a Mavio server on a fresh database for the console smoke tests.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const { TEST_POSTGRES_URL, TEST_REDIS_URL, E2E_API_PORT, E2E_CONSOLE_URL } = process.env;
if (!TEST_POSTGRES_URL || !TEST_REDIS_URL) throw new Error("Set TEST_POSTGRES_URL and TEST_REDIS_URL");

const root = new URL("../../../", import.meta.url);
const pg = createRequire(new URL("packages/registry/package.json", root))("pg");

// This database belongs to these tests, so it is safe to recreate.
const DB = "mavio_console_e2e_test";
const client = new pg.Client(TEST_POSTGRES_URL);
await client.connect();
await client.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
await client.query(`CREATE DATABASE ${DB}`);
await client.end();

const dbUrl = new URL(TEST_POSTGRES_URL);
dbUrl.pathname = `/${DB}`;
const dir = mkdtempSync(join(tmpdir(), "mavio-e2e-"));
const config = join(dir, "mavio.config.yaml");
writeFileSync(config, `version: 1\nmavio: {}\ndatabase: { url: "${dbUrl}" }\ncache: { url: "${TEST_REDIS_URL}" }\nauth: {}\n`);

const server = spawn(process.execPath, [fileURLToPath(new URL("apps/server/dist/main.js", root))], {
  cwd: dir,
  stdio: "inherit",
  env: {
    PATH: process.env.PATH,
    MAVIO_CONFIG_PATH: config,
    MAVIO_HTTP_PORT: E2E_API_PORT,
    MAVIO_ADMIN_API_KEY: "mk_e2e_only",
    MAVIO_REGION: `e2e-${process.pid}`,
    MAVIO_TRUSTED_ORIGINS: E2E_CONSOLE_URL,
  },
});
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => {
  rmSync(dir, { recursive: true, force: true });
  process.exit(code ?? 0);
});
