import type { Principal } from "@mavio/core";

/**
 * `multi` (default): every request authenticates; the console needs a login.
 * `single`: one person runs Mavio for themselves. Requests that carry no
 * credential act as the owner, so the console opens straight to the dashboard.
 * Credentials that are present are still validated, so a wrong API key or
 * Space token is rejected rather than silently becoming the owner.
 */
export type AuthMode = "single" | "multi";

export function authMode(env: NodeJS.ProcessEnv = process.env): AuthMode {
  return env.MAVIO_AUTH_MODE === "single" ? "single" : "multi";
}

export const SINGLE_USER_PRINCIPAL_ID = "owner";

export function singleUserPrincipal(env: NodeJS.ProcessEnv = process.env): Principal {
  return {
    id: SINGLE_USER_PRINCIPAL_ID,
    type: "user",
    workspaceId: env.MAVIO_SINGLE_USER_WORKSPACE ?? "default",
    scopes: ["*"],
  };
}

/**
 * In single mode anyone who can reach the port is the owner, so default to
 * loopback. `MAVIO_HTTP_HOST` overrides it for setups that need it (e.g. a
 * container behind a proxy that does its own auth).
 */
export function listenHost(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.MAVIO_HTTP_HOST) return env.MAVIO_HTTP_HOST;
  return authMode(env) === "single" ? "127.0.0.1" : undefined;
}
