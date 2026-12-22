import { apiUrl } from "./runtime-config";

export { apiUrl };

/** Every console call carries the session cookie; the API allows credentialed CORS (main.ts). */
const req = (url: string | URL, init: RequestInit = {}): Promise<Response> =>
  fetch(url, { credentials: "include", ...init });

const authHeaders = (): Record<string, string> => {
  const key = process.env.NEXT_PUBLIC_MAVIO_ADMIN_API_KEY;
  return key ? { authorization: `Bearer ${key}` } : {};
};

export interface ServerRow {
  id: string;
  workspaceId: string;
  projectId: string;
  name: string;
  sourceType: string;
  transport: { type: string; baseUrl?: string; command?: string; endpoint?: string; dsn?: string };
  tags?: string[];
  version?: string;
  status?: "healthy" | "degraded" | "down" | "unknown";
  lastCheckedAt?: string;
  approvalStatus?: "pending" | "approved" | "rejected";
  submittedBy?: string;
  approvedBy?: string;
  approvedAt?: string;
  rejectionReason?: string;
  metadata?: { userCredential?: UserCredentialSpec; [k: string]: unknown };
}

/** Server needs each user to supply their own API key. */
export interface UserCredentialSpec {
  label?: string;
  header?: string;
  scheme?: string;
  envVar?: string;
  fields?: { name: string; label?: string; secret?: boolean }[];
}

export interface UserCredentialStatus {
  required: boolean;
  label: string;
  configured: boolean;
  updatedAt: string | null;
  fields?: { name: string; label: string; secret: boolean; value?: string }[];
}

/** Credential route for the default account, or for one account when `accountId` is given. */
const credUrl = (id: string, accountId?: string): string =>
  accountId
    ? `${apiUrl()}/api/servers/${encodeURIComponent(id)}/accounts/${encodeURIComponent(accountId)}/credential`
    : `${apiUrl()}/api/servers/${encodeURIComponent(id)}/credential`;

export async function getMyCredential(serverId: string, accountId?: string): Promise<UserCredentialStatus> {
  const res = await req(credUrl(serverId, accountId), { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new Error(res.status === 401 ? "Log in to manage your key" : `credential ${res.status}`);
  return res.json();
}

export async function setMyCredential(
  serverId: string,
  key: string | Record<string, string>,
  accountId?: string,
): Promise<void> {
  const res = await req(credUrl(serverId, accountId), {
    method: "PUT",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify(typeof key === "string" ? { key } : { values: key }),
  });
  if (!res.ok) throw new Error(`save failed (${res.status})`);
}

export async function clearMyCredential(serverId: string, accountId?: string): Promise<void> {
  const res = await req(credUrl(serverId, accountId), { method: "DELETE", headers: authHeaders() });
  if (!res.ok) throw new Error(`remove failed (${res.status})`);
}

export interface ServerAccount {
  id: string;
  label: string;
  isDefault: boolean;
  enabled: boolean;
  /** Header and env values are masked by the API; keys stay visible. */
  transportOverrides: Record<string, unknown>;
}

const accountsUrl = (serverId: string): string =>
  `${apiUrl()}/api/servers/${encodeURIComponent(serverId)}/accounts`;

async function accountsError(res: Response, what: string): Promise<never> {
  const body = (await res.json().catch(() => null)) as { message?: string | string[] } | null;
  const msg = Array.isArray(body?.message) ? body.message.join("; ") : body?.message;
  throw new ApiStatusError(res.status, msg ?? `${what} (${res.status})`);
}

export async function listAccounts(serverId: string): Promise<ServerAccount[]> {
  const res = await req(accountsUrl(serverId), { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) await accountsError(res, "list accounts");
  return res.json();
}

export async function createAccount(
  serverId: string,
  input: { label: string; url?: string },
): Promise<ServerAccount> {
  const res = await req(accountsUrl(serverId), {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify({ label: input.label, transportOverrides: input.url ? { url: input.url } : {} }),
  });
  if (!res.ok) await accountsError(res, "create account");
  return res.json();
}

export async function updateAccount(
  serverId: string,
  accountId: string,
  patch: { label?: string; enabled?: boolean; isDefault?: boolean; transportOverrides?: Record<string, unknown> },
): Promise<ServerAccount> {
  const res = await req(`${accountsUrl(serverId)}/${encodeURIComponent(accountId)}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify(patch),
  });
  if (!res.ok) await accountsError(res, "update account");
  return res.json();
}

export interface AccountProbe {
  ok: boolean;
  accountId: string;
  code?: string;
  latencyMs?: number;
  toolCount?: number;
  error?: string;
}

/** Live check of one account. Upstream failures come back as ok=false, not as an HTTP error. */
export async function testAccount(serverId: string, accountId: string): Promise<AccountProbe> {
  const res = await req(`${accountsUrl(serverId)}/${encodeURIComponent(accountId)}/test`, {
    method: "POST",
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) await accountsError(res, "test account");
  return res.json();
}

export async function deleteAccount(serverId: string, accountId: string): Promise<void> {
  const res = await req(`${accountsUrl(serverId)}/${encodeURIComponent(accountId)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) await accountsError(res, "delete account");
}

export interface ToolInfo {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
}

export interface Capabilities {
  tools?: ToolInfo[];
  serverInfo?: { name?: string; version?: string };
}

export class ApiStatusError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** `cookie` lets a server component forward the visitor's session to the API. */
export async function listServers(opts: { cookie?: string } = {}): Promise<ServerRow[]> {
  const headers: Record<string, string> = { ...authHeaders() };
  if (opts.cookie) headers.cookie = opts.cookie;
  const res = await req(`${apiUrl()}/api/servers`, { headers, cache: "no-store" });
  if (!res.ok) throw new ApiStatusError(res.status, `list servers ${res.status}`);
  return res.json();
}

export async function getServer(id: string): Promise<ServerRow> {
  const res = await req(`${apiUrl()}/api/servers/${id}`, { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new Error(`get server ${res.status}`);
  return res.json();
}

export async function getCapabilities(id: string): Promise<Capabilities> {
  const res = await req(`${apiUrl()}/api/servers/${id}/capabilities`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`capabilities ${res.status}`);
  return res.json();
}

export async function importOpenApi(body: {
  id: string;
  workspaceId: string;
  projectId: string;
  url?: string;
  baseUrl?: string;
  upstreamOAuthProvider?: string;
  userCredential?: UserCredentialSpec;
}): Promise<{ ok: boolean; approvalStatus: string; snapshotDeferred: boolean }> {
  const res = await req(`${apiUrl()}/api/imports/openapi`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    approvalStatus?: string;
    snapshotDeferred?: boolean;
    message?: string;
  };
  if (!res.ok) throw new Error(json.message ?? `import ${res.status}`);
  return {
    ok: true,
    approvalStatus: json.approvalStatus ?? "pending",
    snapshotDeferred: json.snapshotDeferred ?? true,
  };
}

export type McpTransport =
  | { type: "stdio"; command: string; args?: string[]; env?: Record<string, string> }
  | {
      type: "http";
      baseUrl: string;
      headers?: Record<string, string>;
      auth?: { type: "bearer"; secretRef: string };
    }
  | {
      type: "sse";
      url: string;
      headers?: Record<string, string>;
      auth?: { type: "bearer"; secretRef: string };
    };

export async function importMcp(body: {
  id: string;
  workspaceId: string;
  projectId: string;
  name?: string;
  transport: McpTransport;
  upstreamOAuthProvider?: string;
  userCredential?: UserCredentialSpec;
}): Promise<{ ok: boolean; approvalStatus: string; snapshotDeferred: boolean }> {
  const res = await req(`${apiUrl()}/api/imports/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as {
    ok?: boolean;
    approvalStatus?: string;
    snapshotDeferred?: boolean;
    message?: string;
  };
  if (!res.ok) throw new Error(json.message ?? `import ${res.status}`);
  return {
    ok: true,
    approvalStatus: json.approvalStatus ?? "pending",
    snapshotDeferred: json.snapshotDeferred ?? true,
  };
}

export async function listPendingImports(): Promise<ServerRow[]> {
  const res = await req(`${apiUrl()}/api/imports/pending`, {
    headers: authHeaders(),
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`list pending ${res.status}`);
  return res.json();
}

export async function approveImport(id: string): Promise<void> {
  const res = await req(`${apiUrl()}/api/imports/${encodeURIComponent(id)}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
  });
  if (!res.ok) throw new Error(`approve ${res.status}`);
}

export async function rejectImport(id: string, reason: string): Promise<void> {
  const res = await req(`${apiUrl()}/api/imports/${encodeURIComponent(id)}/reject`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify({ reason }),
  });
  if (!res.ok) throw new Error(`reject ${res.status}`);
}

export async function callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = await req(`${apiUrl()}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now(),
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return res.json();
}

export interface Snapshot {
  id: string;
  version: string;
  takenAt: string;
  capabilities: Capabilities;
}

export interface CapabilityDiff {
  added: Array<{ name: string }>;
  removed: Array<{ name: string }>;
  changed: Array<{ name: string }>;
  unchanged: number;
}

export async function listSnapshots(serverId: string): Promise<Snapshot[]> {
  const res = await req(`${apiUrl()}/api/servers/${serverId}/snapshots`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`snapshots ${res.status}`);
  return res.json();
}

export async function diffSnapshots(serverId: string, a: string, b: string): Promise<CapabilityDiff> {
  const res = await req(
    `${apiUrl()}/api/servers/${serverId}/snapshots/diff?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`,
    { headers: authHeaders(), cache: "no-store" },
  );
  if (!res.ok) throw new Error(`diff ${res.status}`);
  return res.json();
}

export interface PlaygroundRun {
  id: string;
  serverId: string;
  toolName: string;
  arguments: unknown;
  response: unknown;
  latencyMs: number;
  status: "ok" | "error";
  invokedAt: string;
}

export async function invokePlayground(
  server: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ runId: string; latencyMs: number; response: unknown }> {
  const res = await req(`${apiUrl()}/api/playground/invoke`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify({ server, tool, arguments: args }),
  });
  if (!res.ok) throw new Error(`invoke ${res.status}`);
  return res.json();
}

export async function listRuns(serverId?: string): Promise<PlaygroundRun[]> {
  const url = new URL(`${apiUrl()}/api/playground/runs`);
  if (serverId) url.searchParams.set("server", serverId);
  const res = await req(url, { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new Error(`runs ${res.status}`);
  return res.json();
}

type NosqlImportBody = {
  id: string;
  workspaceId: string;
  projectId: string;
  [key: string]: unknown;
};

async function postNosqlImport(
  kind: "mongodb" | "redis" | "kafka",
  body: NosqlImportBody,
): Promise<{ ok: boolean; approvalStatus: string; snapshotDeferred: boolean }> {
  const res = await req(`${apiUrl()}/api/imports/${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.message ?? `import ${res.status}`);
  return json;
}

export function importMongodb(body: NosqlImportBody & { uri: string; database?: string; allowedCollections?: string[] }) {
  return postNosqlImport("mongodb", body);
}

export function importRedis(body: NosqlImportBody & { url: string }) {
  return postNosqlImport("redis", body);
}

export function importKafka(body: NosqlImportBody & { brokers: string[]; allowedTopics?: string[] }) {
  return postNosqlImport("kafka", body);
}

export async function importSql(body: {
  id: string;
  workspaceId: string;
  projectId: string;
  dialect?: "postgres" | "mysql" | "sqlite";
  dsn: string;
  allowedTables?: string[];
  readOnly?: boolean;
}): Promise<{ ok: boolean; approvalStatus: string; snapshotDeferred: boolean }> {
  const res = await req(`${apiUrl()}/api/imports/sql`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.message ?? `import ${res.status}`);
  return json;
}

export async function importGraphqlEndpoint(body: {
  id: string;
  workspaceId: string;
  projectId: string;
  endpoint: string;
}): Promise<{ ok: boolean; approvalStatus: string; snapshotDeferred: boolean }> {
  const res = await req(`${apiUrl()}/api/imports/graphql`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders() },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.message ?? `import ${res.status}`);
  return json;
}

export interface AuthProvider {
  id: string;
  displayName: string;
  loginUrl: string;
  type?: "oidc" | "local";
  brand?: "google";
}

export interface Me {
  principal: { id: string; type: string; workspaceId: string; scopes: string[] };
  email?: string;
  displayName?: string;
  providerId: string;
  expiresAt: number;
}

export async function listAuthProviders(): Promise<AuthProvider[]> {
  const res = await req(`${apiUrl()}/auth/providers`, { cache: "no-store" });
  if (!res.ok) throw new Error(`providers ${res.status}`);
  return res.json();
}

export async function fetchMe(): Promise<Me | null> {
  const res = await req(`${apiUrl()}/auth/me`, { credentials: "include", cache: "no-store" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`me ${res.status}`);
  return res.json();
}

export async function logout(): Promise<void> {
  await req(`${apiUrl()}/auth/logout`, { method: "POST", credentials: "include" });
}

export interface HopRecord {
  stage: string;
  startedAt: string;
  durationMs: number;
  outcome: "ok" | "error";
}

export interface TraceRecord {
  id: string;
  timestamp: string;
  principalId: string | null;
  workspaceId: string;
  serverId: string;
  toolName: string;
  clientRequest: Record<string, unknown>;
  backendRequest: Record<string, unknown>;
  backendResponse: Record<string, unknown>;
  clientResponse: Record<string, unknown>;
  hops: HopRecord[];
  failStage: string | null;
  schemaDiff: Record<string, unknown> | null;
  nodeId: string | null;
  latencyMs: number;
}

export type TraceFailStage = "transform_request" | "backend" | "transform_response" | "schema_validate" | "any";

export async function listTraces(opts: {
  server?: string;
  tool?: string;
  failStage?: TraceFailStage;
  from?: string;
  to?: string;
  limit?: number;
} = {}): Promise<TraceRecord[]> {
  const url = new URL(`${apiUrl()}/api/traces`);
  if (opts.server) url.searchParams.set("server", opts.server);
  if (opts.tool) url.searchParams.set("tool", opts.tool);
  if (opts.failStage) url.searchParams.set("failStage", opts.failStage);
  if (opts.from) url.searchParams.set("from", opts.from);
  if (opts.to) url.searchParams.set("to", opts.to);
  if (opts.limit) url.searchParams.set("limit", String(opts.limit));
  const res = await req(url, { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new Error(`traces ${res.status}`);
  return res.json();
}

export async function getTrace(id: string): Promise<TraceRecord> {
  const res = await req(`${apiUrl()}/api/traces/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`trace ${res.status}`);
  return res.json();
}

export async function replayTrace(id: string): Promise<{ result: unknown }> {
  const res = await req(`${apiUrl()}/api/traces/${encodeURIComponent(id)}/replay`, {
    method: "POST",
    headers: { ...authHeaders(), "content-type": "application/json" },
  });
  if (!res.ok) throw new Error(`replay ${res.status}`);
  return res.json();
}

export async function deleteServer(id: string): Promise<void> {
  const res = await req(`${apiUrl()}/api/servers/${id}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error(`delete ${res.status}`);
}

export interface ResourceInfo {
  uri: string;
  name?: string;
  description?: string;
  mimeType?: string;
}

export interface PromptArg {
  name: string;
  description?: string;
  required?: boolean;
}

export interface PromptInfo {
  name: string;
  description?: string;
  arguments?: PromptArg[];
}

export interface TransportMeta {
  kind: string;
  endpoint?: string;
  command?: string;
  tls: boolean;
}

export interface ServerDescription {
  server: ServerRow;
  serverInfo: { name?: string; version?: string } | null;
  transportMeta: TransportMeta;
  tools: ToolInfo[];
  resources: ResourceInfo[];
  prompts: PromptInfo[];
  snapshotVersion: string | null;
  snapshotTakenAt: string | null;
}

export async function describeServer(serverId: string): Promise<ServerDescription> {
  const res = await req(`${apiUrl()}/api/inspector/${encodeURIComponent(serverId)}`, {
    headers: authHeaders(),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`inspector ${res.status}`);
  return res.json();
}

export async function explainTool(serverId: string, toolName: string): Promise<ToolInfo & { serverId: string }> {
  const res = await req(
    `${apiUrl()}/api/inspector/${encodeURIComponent(serverId)}/tools/${encodeURIComponent(toolName)}`,
    { headers: authHeaders(), cache: "no-store" },
  );
  if (!res.ok) throw new Error(`explain tool ${res.status}`);
  return res.json();
}

/* ---- Endpoints the server already exposes; typed here for the console. ---- */

async function getJson<T>(path: string, what: string): Promise<T> {
  const res = await req(`${apiUrl()}${path}`, { headers: authHeaders(), cache: "no-store" });
  if (!res.ok) throw new ApiStatusError(res.status, `${what} ${res.status}`);
  return res.json() as Promise<T>;
}

async function sendJson<T>(method: "POST" | "DELETE", path: string, what: string, body?: unknown): Promise<T> {
  const res = await req(`${apiUrl()}${path}`, {
    method,
    headers: { "content-type": "application/json", ...authHeaders() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string | string[] };
  if (!res.ok) {
    const msg = Array.isArray(json.message) ? json.message.join(", ") : json.message;
    throw new ApiStatusError(res.status, msg ?? `${what} ${res.status}`);
  }
  return json as T;
}

export interface AuditRecord {
  id: string;
  at: string;
  actorId: string | null;
  actorType: string | null;
  action: string;
  resource: Record<string, unknown>;
  outcome: string;
  metadata: Record<string, unknown>;
  ip: string | null;
}

export function listAudit(opts: { actor?: string; action?: string; outcome?: string; since?: string; limit?: number } = {}): Promise<AuditRecord[]> {
  const q = new URLSearchParams();
  if (opts.actor) q.set("actor", opts.actor);
  if (opts.action) q.set("action", opts.action);
  if (opts.outcome) q.set("outcome", opts.outcome);
  if (opts.since) q.set("since", opts.since);
  if (opts.limit) q.set("limit", String(opts.limit));
  const qs = q.toString();
  return getJson(`/api/audit${qs ? `?${qs}` : ""}`, "audit");
}

export interface Principal {
  id: string;
  type: "user" | "service";
  displayName: string;
  workspaceId: string;
}

export interface Role {
  name: string;
  inherits?: string[];
  permissions: Array<{
    action: string;
    scope: { workspace?: string; project?: string; server?: string; tool?: string };
    effect: "allow" | "deny";
  }>;
}

export interface RoleAssignment {
  id: string;
  principalId: string;
  roleName: string;
  scope: { workspace?: string; project?: string; server?: string; tool?: string };
}

export const listPrincipals = (): Promise<Principal[]> => getJson("/api/rbac/principals", "principals");
export const listRoles = (): Promise<Role[]> => getJson("/api/rbac/roles", "roles");
export const listAssignments = (): Promise<RoleAssignment[]> => getJson("/api/rbac/assignments", "assignments");
export const createPrincipal = (body: Principal): Promise<Principal> =>
  sendJson("POST", "/api/rbac/principals", "create principal", body);
export const issueApiKey = (principalId: string): Promise<{ principal: Principal; apiKey: string }> =>
  sendJson("POST", `/api/rbac/principals/${encodeURIComponent(principalId)}/keys`, "issue key");
export const assignRole = (body: {
  principalId: string;
  roleName: string;
  workspace?: string;
  project?: string;
  server?: string;
  tool?: string;
}): Promise<{ ok: true }> => sendJson("POST", "/api/rbac/assignments", "assign", body);
export const unassignRole = (id: string): Promise<{ ok: true }> =>
  sendJson("DELETE", `/api/rbac/assignments/${encodeURIComponent(id)}`, "unassign");

export interface VaultStatus {
  primaryKeyId: string;
  keys: Array<{ keyId: string; rowCount: number }>;
  totalRows: number;
}
export const getVaultStatus = (): Promise<VaultStatus> => getJson("/api/admin/vault/status", "vault");

export interface PluginView {
  name: string;
  version: string;
  enabled: boolean;
  mavioApi: string;
  contributes: Record<string, unknown>;
  activatedAt: string | null;
}
export const listPlugins = (): Promise<PluginView[]> => getJson("/api/plugins", "plugins");
export const setPluginEnabled = (name: string, enabled: boolean): Promise<{ ok: true; enabled: boolean }> =>
  sendJson("POST", `/api/plugins/${encodeURIComponent(name)}/${enabled ? "enable" : "disable"}`, "plugin");

export interface Readiness {
  status: "ok" | "unavailable";
  checks: { database: "ok" | "fail"; cache: "ok" | "fail" };
}

/** `/readyz` answers 503 with a body when a dependency is down; both are results, not errors. */
export async function getReadiness(): Promise<Readiness> {
  const res = await req(`${apiUrl()}/readyz`, { cache: "no-store" });
  if (res.status !== 200 && res.status !== 503) throw new ApiStatusError(res.status, `readyz ${res.status}`);
  return res.json() as Promise<Readiness>;
}

export async function getLiveness(): Promise<boolean> {
  const res = await req(`${apiUrl()}/healthz`, { cache: "no-store" });
  return res.ok;
}

/** Raw Prometheus exposition text from `/metrics`. */
export async function getMetricsText(): Promise<string> {
  const res = await req(`${apiUrl()}/metrics`, { cache: "no-store" });
  if (!res.ok) throw new ApiStatusError(res.status, `metrics ${res.status}`);
  return res.text();
}

export async function setUserCredentialSpec(serverId: string, spec: UserCredentialSpec | null): Promise<void> {
  const res = await req(`${apiUrl()}/api/servers/${encodeURIComponent(serverId)}/user-credential-spec`, {
    method: "PUT",
    headers: { "content-type": "application/json", ...authHeaders() },
    body: JSON.stringify(spec),
  });
  if (!res.ok) throw new Error(res.status === 403 ? "Admin permission required" : `save failed (${res.status})`);
}
