import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * `~/.mavio` (or `MAVIO_HOME`): config, generated secrets and the compose file
 * the CLI writes (ADR-032).
 */
export function mavioHome(): string {
  return process.env.MAVIO_HOME ?? join(homedir(), ".mavio");
}

export const paths = {
  config: () => join(mavioHome(), "mavio.config.yaml"),
  env: () => join(mavioHome(), ".env"),
  compose: () => join(mavioHome(), "compose.yaml"),
};

export type EnvMap = Record<string, string>;

export function parseEnv(text: string): EnvMap {
  const out: EnvMap = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export function formatEnv(env: EnvMap): string {
  const header = [
    "# Written by `mavio`. Holds secrets: keep this file private (mode 0600).",
    "# Edit values here, then run `mavio up` again to apply them.",
  ];
  return [...header, ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ""].join("\n");
}

export async function readHomeEnv(): Promise<EnvMap> {
  try {
    return parseEnv(await readFile(paths.env(), "utf8"));
  } catch {
    return {};
  }
}

export async function writeHomeEnv(env: EnvMap): Promise<void> {
  await mkdir(mavioHome(), { recursive: true, mode: 0o700 });
  await writeFile(paths.env(), formatEnv(env), { mode: 0o600 });
  await chmod(paths.env(), 0o600);
}

/** Names set by `loadHomeEnvSync`, as opposed to the user's shell. */
export const homeEnvKeys = new Set<string>();

/** Load `~/.mavio/.env` into `process.env` without overriding what is already set. */
export function loadHomeEnvSync(): void {
  try {
    const env = parseEnv(readFileSync(paths.env(), "utf8"));
    for (const [k, v] of Object.entries(env)) {
      if (process.env[k] !== undefined) continue;
      process.env[k] = v;
      homeEnvKeys.add(k);
    }
  } catch {
    // no home yet
  }
}

const secret = (bytes: number) => randomBytes(bytes).toString("base64url");

export interface InitResult {
  env: EnvMap;
  createdEnv: boolean;
  createdConfig: boolean;
}

/**
 * Create `~/.mavio` with a config and generated secrets. Existing values are
 * kept, so running it again never rotates a password a database already uses.
 */
export async function ensureHome(defaults: EnvMap = {}): Promise<InitResult> {
  await mkdir(mavioHome(), { recursive: true, mode: 0o700 });
  const current = await readHomeEnv();
  const createdEnv = Object.keys(current).length === 0;
  const env: EnvMap = {
    MAVIO_PORT: "4000",
    MAVIO_WEB_PORT: "3000",
    MAVIO_AUTH_MODE: "multi",
    MAVIO_PG_PASSWORD: secret(24),
    MAVIO_ADMIN_API_KEY: `mk_${secret(24)}`,
    // Key-encryption key for the upstream OAuth vault (ADR-019); 32 bytes.
    MAVIO_VAULT_KEYRING: `v1:${randomBytes(32).toString("base64")}`,
    ...defaults,
    ...current,
  };
  await writeHomeEnv(env);

  let createdConfig = false;
  if (!existsSync(paths.config())) {
    await writeFile(paths.config(), CONFIG_TEMPLATE, { mode: 0o600 });
    createdConfig = true;
  }
  return { env, createdEnv, createdConfig };
}

export const CONFIG_TEMPLATE = `# Mavio configuration. Reference: docs/CONFIGURATION.md
version: 1
mavio:
  dataDir: ./.mavio
database:
  url: \${MAVIO_DB_URL}
cache:
  url: \${MAVIO_REDIS_URL}
auth:
  providers:
    - type: apiKey
      id: default
  # Sign in with Google limited to your Workspace (ADR-031). Uncomment and set
  # GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET in ~/.mavio/.env.
  # oidc:
  #   providers:
  #     - id: google
  #       issuer: https://accounts.google.com
  #       clientId: \${GOOGLE_CLIENT_ID}
  #       clientSecretRef: env:GOOGLE_CLIENT_SECRET
  #       redirectUri: http://localhost:4000/auth/google/callback
  #       policy:
  #         allowedDomains: [acme.com]
  #         requireHostedDomain: true
  #         defaultRole: viewer
  #   admins:
  #     - email: you@acme.com
  #       role: owner
workspaces:
  - id: default
    name: Default workspace
    projects:
      - id: sandbox
        name: Sandbox
servers: []
router:
  endpoint: /mcp
`;

/** Admin API base URL for commands that talk to the server. */
export function defaultApiUrl(): string {
  return process.env.MAVIO_API_URL ?? `http://localhost:${process.env.MAVIO_PORT ?? "4000"}`;
}
