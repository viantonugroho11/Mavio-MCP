/**
 * Must match the server's `MAVIO_AUTH_MODE`.
 * - `multi` (default): people sign in; the login page has no navigation.
 * - `single`: one owner, no login page; the console opens on the dashboard.
 */
export type AuthMode = "single" | "multi";

export const AUTH_MODE: AuthMode = process.env.NEXT_PUBLIC_MAVIO_AUTH_MODE === "single" ? "single" : "multi";

export const isSingleUser = AUTH_MODE === "single";
