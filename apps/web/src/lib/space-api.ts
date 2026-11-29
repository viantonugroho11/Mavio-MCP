import { API_URL } from "./api";

/** ADR-030 Mavio Space client. All calls use the browser session cookie. */

export type SpaceAppType = "confidential" | "public";
export type SpaceAppStatus = "active" | "suspended";

export interface SpaceApp {
  id: string;
  workspaceId: string;
  name: string;
  ownerPrincipalId: string;
  type: SpaceAppType;
  redirectUris: string[];
  allowedScopes: string[];
  status: SpaceAppStatus;
  requiresApproval: boolean;
  createdAt: string;
}

export interface SpaceGrant {
  id: string;
  appId: string;
  principalId: string;
  scopes: string[];
  grantedAt: string;
}

export interface SpaceSecretInfo {
  id: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface MyGrant extends SpaceGrant {
  app: { id: string; name: string; type: SpaceAppType; status: SpaceAppStatus } | null;
}

export interface ConsentInfo {
  app: { id: string; name: string; type: SpaceAppType };
  scopes: string[];
  redirect_uri: string;
  state?: string;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  if (res.status === 204) return undefined as T;
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const msg = (body.message ?? body.error_description ?? body.error ?? `request failed (${res.status})`) as string;
    throw new SpaceApiError(res.status, Array.isArray(msg) ? msg.join(", ") : String(msg), body);
  }
  return body as T;
}

export class SpaceApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly body: Record<string, unknown>,
  ) {
    super(message);
  }
}

export const listSpaceApps = () => call<{ apps: SpaceApp[]; canApprove: boolean }>("/api/space/apps");

export const createSpaceApp = (input: {
  name: string;
  type: SpaceAppType;
  redirectUris: string[];
  allowedScopes: string[];
}) => call<{ app: SpaceApp; clientSecret?: string }>("/api/space/apps", { method: "POST", body: JSON.stringify(input) });

export const getSpaceApp = (id: string) =>
  call<{ app: SpaceApp; secrets: SpaceSecretInfo[]; grants: SpaceGrant[]; canApprove: boolean }>(
    `/api/space/apps/${encodeURIComponent(id)}`,
  );

export const issueSpaceSecret = (id: string) =>
  call<{ clientSecret: string }>(`/api/space/apps/${encodeURIComponent(id)}/secrets`, { method: "POST" });

export const revokeSpaceSecret = (id: string, secretId: string) =>
  call<void>(`/api/space/apps/${encodeURIComponent(id)}/secrets/${encodeURIComponent(secretId)}`, { method: "DELETE" });

export const revokeAppGrant = (id: string, grantId: string) =>
  call<void>(`/api/space/apps/${encodeURIComponent(id)}/grants/${encodeURIComponent(grantId)}`, { method: "DELETE" });

export const setSpaceAppStatus = (id: string, status: SpaceAppStatus) =>
  call<{ app: SpaceApp }>(`/api/space/apps/${encodeURIComponent(id)}/status`, {
    method: "POST",
    body: JSON.stringify({ status }),
  });

export const setSpaceAppDestructive = (id: string, allowed: boolean) =>
  call<{ app: SpaceApp }>(`/api/space/apps/${encodeURIComponent(id)}/destructive`, {
    method: "POST",
    body: JSON.stringify({ allowed }),
  });

export const listMyGrants = () => call<{ grants: MyGrant[] }>("/api/space/me/grants");

export const revokeMyGrant = (grantId: string) =>
  call<void>(`/api/space/me/grants/${encodeURIComponent(grantId)}`, { method: "DELETE" });

/** Reads the consent descriptor; may instead return `{ redirect }` for a request error. */
export const describeConsent = (query: string) =>
  call<ConsentInfo | { redirect: string }>(`/space/oauth/authorize${query}`, { headers: { accept: "application/json" } });

export const decideConsent = (params: Record<string, string>, decision: "approve" | "deny") =>
  call<{ redirect: string }>("/space/oauth/authorize", {
    method: "POST",
    body: JSON.stringify({ ...params, decision }),
  });

/** Human wording for a scope, shown on the consent screen. */
export function describeScope(scope: string): string {
  if (scope === "tools:read") return "See which tools you can use";
  if (scope.startsWith("server:")) return `Use any tool on server ${scope.slice(7)}`;
  if (scope.startsWith("tool:")) return `Use the tool ${scope.slice(5)}`;
  if (scope === "effect:read") return "Read data only";
  if (scope === "effect:write") return "Create and change data";
  if (scope === "effect:destructive") return "Delete data or take irreversible actions";
  return scope;
}
