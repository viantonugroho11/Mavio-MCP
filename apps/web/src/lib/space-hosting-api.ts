import { apiUrl } from "./api";

/** ADR-034 owner client: hosting visibility, delegation, shares and access requests. */

export type SpaceVisibility = "private" | "org" | "users";

export interface AccessRequest {
  id: string;
  appId: string;
  requesterPrincipalId: string;
  requesterEmail: string;
  status: "pending" | "approved" | "rejected";
  createdAt: string;
}

export class HostingApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    credentials: "include",
    cache: "no-store",
    headers: { "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const raw = body.message ?? body.error ?? `request failed (${res.status})`;
    const msg = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join(", ") : JSON.stringify(raw);
    throw new HostingApiError(res.status, msg);
  }
  return body as T;
}

const base = (appId: string) => `/api/space/apps/${encodeURIComponent(appId)}`;

export const setVisibility = (appId: string, visibility: SpaceVisibility) =>
  call<{ visibility: SpaceVisibility }>(`${base(appId)}/visibility`, {
    method: "PUT",
    body: JSON.stringify({ visibility }),
  });

export const setDelegation = (appId: string, delegated: boolean) =>
  call<{ delegated: boolean }>(`${base(appId)}/delegation`, {
    method: "PUT",
    body: JSON.stringify({ delegated }),
  });

export const addShare = (appId: string, email: string) =>
  call<{ shared: boolean }>(`${base(appId)}/shares`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });

export const removeShare = (appId: string, email: string) =>
  call<{ removed: boolean }>(`${base(appId)}/shares/${encodeURIComponent(email)}`, { method: "DELETE" });

export const listAccessRequests = (appId: string) => call<AccessRequest[]>(`${base(appId)}/access-requests`);

export const decideAccessRequest = (appId: string, requestId: string, approve: boolean) =>
  call<{ approved: boolean }>(`${base(appId)}/access-requests/${encodeURIComponent(requestId)}/decide`, {
    method: "POST",
    body: JSON.stringify({ approve }),
  });

export const listShares = (appId: string) => call<{ shares: string[] }>(`${base(appId)}/shares`);
