/**
 * Console settings read at run time, not build time (ADR-032), so one web
 * image works for any API URL and for single- or multi-user mode.
 *
 * - On the server: environment variables of the web process.
 * - In the browser: `window.__MAVIO_CONFIG__`, written by the root layout.
 *
 * `NEXT_PUBLIC_*` variables still work as a fallback for `next dev`.
 */
export interface RuntimeConfig {
  /** API URL the browser uses. */
  apiUrl: string;
  authMode: "single" | "multi";
}

declare global {
  interface Window {
    __MAVIO_CONFIG__?: RuntimeConfig;
  }
}

const DEFAULT_API_URL = "http://localhost:4000";

/** Read on the server only; the layout passes the result to the browser. */
export function serverRuntimeConfig(): RuntimeConfig {
  const mode = process.env.MAVIO_AUTH_MODE ?? process.env.NEXT_PUBLIC_MAVIO_AUTH_MODE;
  return {
    apiUrl: process.env.MAVIO_API_URL ?? process.env.NEXT_PUBLIC_MAVIO_API_URL ?? DEFAULT_API_URL,
    authMode: mode === "single" ? "single" : "multi",
  };
}

export function runtimeConfig(): RuntimeConfig {
  if (typeof window !== "undefined" && window.__MAVIO_CONFIG__) return window.__MAVIO_CONFIG__;
  return serverRuntimeConfig();
}

/** API base URL for the current side: browser URL in the browser, internal URL on the server when set. */
export function apiUrl(): string {
  if (typeof window === "undefined" && process.env.MAVIO_INTERNAL_API_URL) {
    return process.env.MAVIO_INTERNAL_API_URL;
  }
  return runtimeConfig().apiUrl;
}

/** Inline script that hands the config to the browser. `<` is escaped so the JSON cannot close the tag. */
export function runtimeConfigScript(): string {
  return `window.__MAVIO_CONFIG__=${JSON.stringify(serverRuntimeConfig()).replace(/</g, "\\u003c")};`;
}
