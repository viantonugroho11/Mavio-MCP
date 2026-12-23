import type { Generated } from "kysely";

export interface ServerAccountsTable {
  id: string;
  server_id: string;
  label: string;
  is_default: Generated<boolean>;
  enabled: Generated<boolean>;
  transport_overrides: unknown;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface ServersTable {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  source_type: string;
  transport: unknown;
  version: string | null;
  metadata: unknown;
  tags: string[];
  status: string;
  approval_status: Generated<string>;
  submitted_by: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  rejection_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface CapabilitySnapshotsTable {
  id: Generated<string>;
  server_id: string;
  version: string;
  capabilities: unknown;
  taken_at: Generated<Date>;
}

export interface PrincipalsTable {
  id: string;
  type: string;
  display_name: string;
  api_key_hash: string | null;
  workspace_id: string;
  created_at: Generated<Date>;
}

export interface RoleAssignmentsTable {
  id: Generated<string>;
  principal_id: string;
  role_name: string;
  workspace_id: string | null;
  project_id: string | null;
  server_id: string | null;
  tool_name: string | null;
  /** ADR-031: 'manual' or 'oidc-policy'. */
  source: Generated<string>;
  created_at: Generated<Date>;
}

export interface RolesTable {
  name: string;
  inherits: string[];
  permissions: unknown;
  builtin: boolean;
  created_at: Generated<Date>;
}

export interface OidcProvidersTable {
  id: string;
  display_name: string;
  issuer_url: string;
  client_id: string;
  client_secret_ref: string;
  redirect_uri: string;
  scopes: string[];
  enabled: boolean;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface PlaygroundRunsTable {
  id: Generated<string>;
  principal_id: string;
  server_id: string;
  tool_name: string;
  arguments: unknown;
  response: unknown;
  latency_ms: number;
  status: string;
  invoked_at: Generated<Date>;
}

export interface PluginsTable {
  name: string;
  version: string;
  enabled: boolean;
  package_dir: string | null;
  approved_manifest: Generated<string | null>;
  installed_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface AuditLogsTable {
  id: Generated<string>;
  at: Generated<Date>;
  actor_id: string | null;
  actor_type: string | null;
  action: string;
  resource: unknown;
  outcome: string;
  metadata: unknown;
  ip: string | null;
}

export interface PrincipalUpstreamCredentialsTable {
  id: Generated<string>;
  principal_id: string;
  provider_id: string;
  key_id: string;
  wrapped_dek: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  ciphertext: Buffer;
  token_type: string;
  scopes: string[];
  expires_at: Date | null;
  issuer: string | null;
  subject: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface EventRoutesTable {
  id: string;
  workspace_id: string;
  project_id: string;
  name: string;
  source_type: string;
  match: unknown;
  mcp_target: unknown;
  principal_id: string;
  schema_ref: string | null;
  schema_json: unknown | null;
  auth: unknown;
  enabled: Generated<boolean>;
  approval_status: Generated<string>;
  submitted_by: string | null;
  approved_by: string | null;
  approved_at: Date | null;
  rejection_reason: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface InvocationTracesTable {
  id: Generated<string>;
  timestamp: Generated<Date>;
  principal_id: string | null;
  workspace_id: string;
  server_id: string;
  tool_name: string;
  client_request: unknown;
  backend_request: unknown;
  backend_response: unknown;
  client_response: unknown;
  hops: unknown;
  fail_stage: string | null;
  schema_diff: unknown | null;
  node_id: string | null;
  latency_ms: number;
}

export interface LocalUsersTable {
  id: Generated<string>;
  username: string;
  email: string | null;
  display_name: string;
  password_hash: string;
  workspace_id: Generated<string>;
  enabled: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

export interface SpaceAppsTable {
  id: Generated<string>;
  workspace_id: string;
  name: string;
  owner_principal_id: string;
  service_principal_id: string;
  type: string;
  redirect_uris: string[];
  allowed_scopes: string[];
  status: string;
  requires_approval: Generated<boolean>;
  visibility: Generated<string>;
  delegated: Generated<boolean>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** ADR-034 slice 5: emails allowed to view a `users`-visibility app. */
export interface SpaceSharesTable {
  app_id: string;
  email: string;
  created_at: Generated<Date>;
}

/** ADR-034 slice 5: pending/decided requests for viewer access. */
export interface SpaceAccessRequestsTable {
  id: Generated<string>;
  app_id: string;
  requester_principal_id: string;
  requester_email: string;
  status: Generated<string>;
  decided_by: string | null;
  created_at: Generated<Date>;
  decided_at: Date | null;
}

/** ADR-034 item: per-tool approval mode set by an owner or approver. */
export interface SpaceToolApprovalsTable {
  app_id: string;
  tool: string;
  mode: string;
  updated_at: Generated<Date>;
}

/** ADR-034: one row per uploaded static bundle version of a Space app. */
export interface SpaceAppBundlesTable {
  id: Generated<string>;
  app_id: string;
  version: number;
  sha256: string;
  file_count: number;
  total_bytes: number;
  active: Generated<boolean>;
  created_at: Generated<Date>;
}

export interface SpaceAppSecretsTable {
  id: Generated<string>;
  app_id: string;
  secret_hash: string;
  created_at: Generated<Date>;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

export interface SpaceGrantsTable {
  id: Generated<string>;
  app_id: string;
  principal_id: string;
  scopes: string[];
  granted_at: Generated<Date>;
  revoked_at: Date | null;
}

export interface SpaceTokensTable {
  id: Generated<string>;
  token_hash: string;
  app_id: string;
  grant_id: string | null;
  principal_id: string;
  expires_at: Date;
  created_at: Generated<Date>;
  revoked_at: Date | null;
}

export interface SpaceAuthCodesTable {
  id: Generated<string>;
  code_hash: string;
  grant_id: string;
  redirect_uri: string;
  code_challenge: string;
  expires_at: Date;
  used_at: Date | null;
  created_at: Generated<Date>;
}

export interface SpaceRefreshTokensTable {
  id: Generated<string>;
  token_hash: string;
  grant_id: string;
  expires_at: Date;
  revoked_at: Date | null;
  rotated_at: Date | null;
  created_at: Generated<Date>;
}

export interface Database {
  servers: ServersTable;
  local_users: LocalUsersTable;
  capability_snapshots: CapabilitySnapshotsTable;
  principals: PrincipalsTable;
  role_assignments: RoleAssignmentsTable;
  roles: RolesTable;
  playground_runs: PlaygroundRunsTable;
  oidc_providers: OidcProvidersTable;
  plugins: PluginsTable;
  audit_logs: AuditLogsTable;
  principal_upstream_credentials: PrincipalUpstreamCredentialsTable;
  server_accounts: ServerAccountsTable;
  event_routes: EventRoutesTable;
  invocation_traces: InvocationTracesTable;
  space_apps: SpaceAppsTable;
  space_app_bundles: SpaceAppBundlesTable;
  space_shares: SpaceSharesTable;
  space_access_requests: SpaceAccessRequestsTable;
  space_tool_approvals: SpaceToolApprovalsTable;
  space_app_secrets: SpaceAppSecretsTable;
  space_grants: SpaceGrantsTable;
  space_tokens: SpaceTokensTable;
  space_auth_codes: SpaceAuthCodesTable;
  space_refresh_tokens: SpaceRefreshTokensTable;
}
