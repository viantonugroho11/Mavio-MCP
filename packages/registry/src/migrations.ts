import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

/** Arbitrary constant: the Postgres advisory lock key for schema migrations. */
const MIGRATION_LOCK_KEY = 7_420_351_118;

/**
 * Apply every schema change. Each statement is idempotent (IF NOT EXISTS), so
 * running it again is safe. A session-level advisory lock makes replicas that
 * boot together run it one at a time (ADR-032).
 */
export async function runMigrations(db: Kysely<Database>): Promise<void> {
  await db.connection().execute(async (conn) => {
    await sql`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`.execute(conn);
    try {
      await applyAll(conn);
    } finally {
      await sql`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`.execute(conn);
    }
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function applyAll(db: Kysely<any>): Promise<void> {

  await sql`
    CREATE TABLE IF NOT EXISTS servers (
      id            text PRIMARY KEY,
      workspace_id  text NOT NULL,
      project_id    text NOT NULL,
      name          text NOT NULL,
      source_type   text NOT NULL,
      transport     jsonb NOT NULL,
      version       text,
      metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
      tags          text[] NOT NULL DEFAULT '{}',
      status        text NOT NULL DEFAULT 'unknown',
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS servers_workspace_idx
      ON servers (workspace_id, project_id);
  `.execute(db);

  await sql`
    ALTER TABLE servers
      ADD COLUMN IF NOT EXISTS approval_status  text NOT NULL DEFAULT 'pending',
      ADD COLUMN IF NOT EXISTS submitted_by     text,
      ADD COLUMN IF NOT EXISTS approved_by      text,
      ADD COLUMN IF NOT EXISTS approved_at      timestamptz,
      ADD COLUMN IF NOT EXISTS rejection_reason text;
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS servers_approval_status_idx
      ON servers (approval_status);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS servers_tags_idx
      ON servers USING GIN (tags);
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS capability_snapshots (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      server_id     text NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      version       text NOT NULL,
      capabilities  jsonb NOT NULL,
      taken_at      timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS capability_snapshots_server_idx
      ON capability_snapshots (server_id, taken_at DESC);
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS principals (
      id            text PRIMARY KEY,
      type          text NOT NULL,
      display_name  text NOT NULL,
      api_key_hash  text UNIQUE,
      workspace_id  text NOT NULL,
      created_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS principals_workspace_idx
      ON principals (workspace_id);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS principals_api_key_hash_idx
      ON principals (api_key_hash) WHERE api_key_hash IS NOT NULL;
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS roles (
      name         text PRIMARY KEY,
      inherits     text[] NOT NULL DEFAULT '{}',
      permissions  jsonb NOT NULL,
      builtin      boolean NOT NULL DEFAULT false,
      created_at   timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS role_assignments (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_id  text NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
      role_name     text NOT NULL,
      workspace_id  text,
      project_id    text,
      server_id     text,
      tool_name     text,
      created_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS role_assignments_principal_idx
      ON role_assignments (principal_id);
  `.execute(db);

  // ADR-031: where an assignment came from. 'oidc-policy' rows are owned by the
  // sign-in policy and replaced on every sign-in; 'manual' rows are never touched.
  await sql`
    ALTER TABLE role_assignments
      ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'manual';
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS playground_runs (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_id  text NOT NULL,
      server_id     text NOT NULL,
      tool_name     text NOT NULL,
      arguments     jsonb NOT NULL,
      response      jsonb NOT NULL,
      latency_ms    integer NOT NULL,
      status        text NOT NULL,
      invoked_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS playground_runs_invoked_idx
      ON playground_runs (server_id, invoked_at DESC);
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS oidc_providers (
      id                 text PRIMARY KEY,
      display_name       text NOT NULL,
      issuer_url         text NOT NULL,
      client_id          text NOT NULL,
      client_secret_ref  text NOT NULL,
      redirect_uri       text NOT NULL,
      scopes             text[] NOT NULL DEFAULT ARRAY['openid','profile','email'],
      enabled            boolean NOT NULL DEFAULT true,
      created_at         timestamptz NOT NULL DEFAULT now(),
      updated_at         timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS oidc_providers_enabled_idx
      ON oidc_providers (enabled) WHERE enabled = true;
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS plugins (
      name          text PRIMARY KEY,
      version       text NOT NULL,
      enabled       boolean NOT NULL DEFAULT true,
      package_dir   text,
      installed_at  timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      at          timestamptz NOT NULL DEFAULT now(),
      actor_id    text,
      actor_type  text,
      action      text NOT NULL,
      resource    jsonb NOT NULL DEFAULT '{}'::jsonb,
      outcome     text NOT NULL,
      metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
      ip          text
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS audit_logs_at_idx
      ON audit_logs (at DESC);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS audit_logs_actor_idx
      ON audit_logs (actor_id, at DESC);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS audit_logs_action_idx
      ON audit_logs (action, at DESC);
  `.execute(db);

  // Per-principal upstream OAuth credentials (ADR-018 + ADR-019).
  // Envelope encryption: DEK per row, wrapped by a KEK selected by key_id
  // from the runtime keyring.
  await sql`
    CREATE TABLE IF NOT EXISTS principal_upstream_credentials (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      principal_id   text NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
      provider_id    text NOT NULL,
      key_id         text NOT NULL,
      wrapped_dek    bytea NOT NULL,
      iv             bytea NOT NULL,
      auth_tag       bytea NOT NULL,
      ciphertext     bytea NOT NULL,
      token_type     text NOT NULL DEFAULT 'Bearer',
      scopes         text[] NOT NULL DEFAULT '{}',
      expires_at     timestamptz,
      issuer         text,
      subject        text,
      created_at     timestamptz NOT NULL DEFAULT now(),
      updated_at     timestamptz NOT NULL DEFAULT now(),
      UNIQUE (principal_id, provider_id)
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS principal_upstream_expires_idx
      ON principal_upstream_credentials (expires_at)
      WHERE expires_at IS NOT NULL;
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS principal_upstream_key_id_idx
      ON principal_upstream_credentials (key_id);
  `.execute(db);

  // Event Bridge routes (ADR-022).
  await sql`
    CREATE TABLE IF NOT EXISTS event_routes (
      id                text PRIMARY KEY,
      workspace_id      text NOT NULL,
      project_id        text NOT NULL,
      name              text NOT NULL,
      source_type       text NOT NULL,
      match             jsonb NOT NULL,
      mcp_target        jsonb NOT NULL,
      principal_id      text NOT NULL REFERENCES principals(id) ON DELETE RESTRICT,
      schema_ref        text,
      auth              jsonb NOT NULL DEFAULT '{}'::jsonb,
      enabled           boolean NOT NULL DEFAULT true,
      approval_status   text NOT NULL DEFAULT 'pending',
      submitted_by      text,
      approved_by       text,
      approved_at       timestamptz,
      rejection_reason  text,
      created_at        timestamptz NOT NULL DEFAULT now(),
      updated_at        timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS event_routes_workspace_idx
      ON event_routes (workspace_id, project_id);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS event_routes_approval_status_idx
      ON event_routes (approval_status);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS event_routes_source_type_idx
      ON event_routes (source_type) WHERE enabled = true;
  `.execute(db);

  await sql`
    ALTER TABLE event_routes
      ADD COLUMN IF NOT EXISTS schema_json jsonb;
  `.execute(db);

  // Trace Inspector (ADR-020): opt-in invocation tracing.
  await sql`
    CREATE TABLE IF NOT EXISTS invocation_traces (
      id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      timestamp        timestamptz NOT NULL DEFAULT now(),
      principal_id     text,
      workspace_id     text NOT NULL,
      server_id        text NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      tool_name        text NOT NULL,
      client_request   jsonb NOT NULL,
      backend_request  jsonb NOT NULL,
      backend_response jsonb NOT NULL,
      client_response  jsonb NOT NULL,
      hops             jsonb NOT NULL DEFAULT '[]'::jsonb,
      fail_stage       text,
      schema_diff      jsonb,
      node_id          text,
      latency_ms       integer NOT NULL
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS invocation_traces_server_tool_idx
      ON invocation_traces (server_id, tool_name, timestamp DESC);
  `.execute(db);

  // The retention job deletes by age alone.
  await sql`
    CREATE INDEX IF NOT EXISTS invocation_traces_timestamp_idx
      ON invocation_traces (timestamp);
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS invocation_traces_fail_stage_idx
      ON invocation_traces (fail_stage, timestamp DESC)
      WHERE fail_stage IS NOT NULL;
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS local_users (
      id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      username      text NOT NULL UNIQUE,
      email         text,
      display_name  text NOT NULL,
      password_hash text NOT NULL,
      workspace_id  text NOT NULL DEFAULT 'default',
      enabled       boolean NOT NULL DEFAULT true,
      created_at    timestamptz NOT NULL DEFAULT now(),
      updated_at    timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS local_users_username_idx
      ON local_users (username);
  `.execute(db);

  // ADR-030 Mavio Space
  await sql`
    CREATE TABLE IF NOT EXISTS space_apps (
      id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id         text NOT NULL,
      name                 text NOT NULL,
      owner_principal_id   text NOT NULL,
      service_principal_id text NOT NULL REFERENCES principals(id) ON DELETE CASCADE,
      type                 text NOT NULL CHECK (type IN ('confidential', 'public')),
      redirect_uris        text[] NOT NULL DEFAULT '{}',
      allowed_scopes       text[] NOT NULL DEFAULT '{}',
      status               text NOT NULL DEFAULT 'suspended' CHECK (status IN ('active', 'suspended')),
      requires_approval    boolean NOT NULL DEFAULT true,
      created_at           timestamptz NOT NULL DEFAULT now(),
      updated_at           timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS space_apps_workspace_idx ON space_apps (workspace_id);
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS space_app_secrets (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      app_id       uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      secret_hash  text NOT NULL UNIQUE,
      created_at   timestamptz NOT NULL DEFAULT now(),
      last_used_at timestamptz,
      revoked_at   timestamptz
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS space_grants (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      app_id       uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      principal_id text NOT NULL,
      scopes       text[] NOT NULL DEFAULT '{}',
      granted_at   timestamptz NOT NULL DEFAULT now(),
      revoked_at   timestamptz
    );
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS space_grants_active_uq
      ON space_grants (app_id, principal_id) WHERE revoked_at IS NULL;
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS space_tokens (
      id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash   text NOT NULL UNIQUE,
      app_id       uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      grant_id     uuid REFERENCES space_grants(id) ON DELETE CASCADE,
      principal_id text NOT NULL,
      expires_at   timestamptz NOT NULL,
      created_at   timestamptz NOT NULL DEFAULT now(),
      revoked_at   timestamptz
    );
  `.execute(db);

  await sql`
    CREATE INDEX IF NOT EXISTS space_tokens_expiry_idx ON space_tokens (expires_at);
  `.execute(db);

  // ADR-034: static bundle versions for hosted Space apps. One active version
  // per app; activation is a single transaction, old rows stay for rollback.
  await sql`
    CREATE TABLE IF NOT EXISTS space_app_bundles (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      app_id      uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      version     integer NOT NULL,
      sha256      text NOT NULL,
      file_count  integer NOT NULL,
      total_bytes bigint NOT NULL,
      active      boolean NOT NULL DEFAULT false,
      created_at  timestamptz NOT NULL DEFAULT now(),
      UNIQUE (app_id, version)
    );
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS space_app_bundles_active_uq
      ON space_app_bundles (app_id) WHERE active;
  `.execute(db);

  // ADR-034: approval mode per tool for a hosted Space. Absent row = the default
  // for the tool's effect (see space-hosting/approval.ts).
  await sql`
    CREATE TABLE IF NOT EXISTS space_tool_approvals (
      app_id     uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      tool       text NOT NULL,
      mode       text NOT NULL CHECK (mode IN ('auto', 'ask')),
      updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (app_id, tool)
    );
  `.execute(db);

  // ADR-034 slice 5: visibility + delegation on Space apps
  await sql`
    ALTER TABLE space_apps
      ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private'
        CHECK (visibility IN ('private', 'org', 'users'));
  `.execute(db);

  await sql`
    ALTER TABLE space_apps
      ADD COLUMN IF NOT EXISTS delegated boolean NOT NULL DEFAULT false;
  `.execute(db);

  // ADR-034 slice 5: email allow-list for visibility = 'users'
  await sql`
    CREATE TABLE IF NOT EXISTS space_shares (
      app_id     uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      email      text NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (app_id, email)
    );
  `.execute(db);

  // ADR-034 slice 5: viewer access requests, decided by an approver
  await sql`
    CREATE TABLE IF NOT EXISTS space_access_requests (
      id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      app_id                 uuid NOT NULL REFERENCES space_apps(id) ON DELETE CASCADE,
      requester_principal_id text NOT NULL,
      requester_email        text NOT NULL,
      status                 text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
      decided_by             text,
      created_at             timestamptz NOT NULL DEFAULT now(),
      decided_at             timestamptz
    );
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS space_access_requests_pending_uq
      ON space_access_requests (app_id, requester_principal_id) WHERE status = 'pending';
  `.execute(db);

  // ADR-030 item 3: OAuth authorization codes + rotating refresh tokens
  await sql`
    CREATE TABLE IF NOT EXISTS space_auth_codes (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      code_hash      text NOT NULL UNIQUE,
      grant_id       uuid NOT NULL REFERENCES space_grants(id) ON DELETE CASCADE,
      redirect_uri   text NOT NULL,
      code_challenge text NOT NULL,
      expires_at     timestamptz NOT NULL,
      used_at        timestamptz,
      created_at     timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);

  await sql`
    CREATE TABLE IF NOT EXISTS space_refresh_tokens (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      token_hash  text NOT NULL UNIQUE,
      grant_id    uuid NOT NULL REFERENCES space_grants(id) ON DELETE CASCADE,
      expires_at  timestamptz NOT NULL,
      revoked_at  timestamptz,
      rotated_at  timestamptz,
      created_at  timestamptz NOT NULL DEFAULT now()
    );
  `.execute(db);


  // Multi-account servers (docs/plans/multi-account-servers.md). One server can
  // have several child accounts; each account owns its own credential and
  // transport overrides. Account ids are dot- and @-free so they can appear in
  // the `serverId@accountId.tool` selector.
  await sql`
    CREATE TABLE IF NOT EXISTS server_accounts (
      id                  text PRIMARY KEY CHECK (id !~ '[.@]'),
      server_id           text NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
      label               text NOT NULL,
      is_default          boolean NOT NULL DEFAULT false,
      enabled             boolean NOT NULL DEFAULT true,
      transport_overrides jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at          timestamptz NOT NULL DEFAULT now(),
      updated_at          timestamptz NOT NULL DEFAULT now(),
      UNIQUE (server_id, label)
    );
  `.execute(db);

  await sql`
    CREATE UNIQUE INDEX IF NOT EXISTS server_accounts_one_default_idx
      ON server_accounts (server_id) WHERE is_default;
  `.execute(db);

  // Backfill: every existing server gets a default account. The id formula
  // must match defaultAccountId() in account-ids.ts.
  await sql`
    INSERT INTO server_accounts (id, server_id, label, is_default)
    SELECT 'acc_' || substr(md5(s.id), 1, 16), s.id, 'default', true
    FROM servers s
    ON CONFLICT DO NOTHING;
  `.execute(db);

  // Re-key existing per-user credentials from the server to its default account.
  // Idempotent: rows already keyed by account id no longer match the server id.
  await sql`
    UPDATE principal_upstream_credentials c
    SET provider_id = 'user-key:' || a.id
    FROM server_accounts a
    WHERE a.is_default AND c.provider_id = 'user-key:' || a.server_id;
  `.execute(db);

  // ADR-008: the plugin manifest an administrator agreed to. A plugin whose
  // manifest differs does not run until it is enabled again.
  await sql`ALTER TABLE plugins ADD COLUMN IF NOT EXISTS approved_manifest text;`.execute(db);
}
