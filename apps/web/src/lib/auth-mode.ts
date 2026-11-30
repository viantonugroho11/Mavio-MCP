import { runtimeConfig } from "./runtime-config";

/**
 * Must match the server's `MAVIO_AUTH_MODE`.
 * - `multi` (default): people sign in; the login page has no navigation.
 * - `single`: one owner, no login page; the console opens on the dashboard.
 */
export type AuthMode = "single" | "multi";

export function authMode(): AuthMode {
  return runtimeConfig().authMode;
}

export function isSingleUser(): boolean {
  return authMode() === "single";
}
