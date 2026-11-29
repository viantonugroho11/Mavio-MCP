import type { Request, Response, NextFunction } from "express";
import { authMode } from "./auth-mode.js";

const SESSION_COOKIE = "mavio_sid";
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF defense for session-cookie requests. When a state-changing request
 * carries a `mavio_sid` cookie, we require that the request's Origin (or
 * Referer, as fallback) matches one of the configured trusted origins.
 * Bearer-token (API key) requests are exempt — API keys are not automatically
 * sent by browsers, so the CSRF threat model does not apply.
 *
 * Configure via env: MAVIO_TRUSTED_ORIGINS = "https://console.example.com,https://ops.example.com"
 * In dev (unset), we default to allowing localhost/127.0.0.1 on any port.
 */
export function csrfProtection() {
  const configured = (process.env.MAVIO_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  return function csrfMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (!UNSAFE_METHODS.has(req.method)) return next();

    const cookieHeader = req.headers.cookie ?? "";
    const hasSessionCookie = cookieHeader.split(";").some((c) => c.trim().startsWith(`${SESSION_COOKIE}=`));
    // Single-user mode: a request with no credential acts as the owner, so a
    // browser on any other site could act as the owner too. Treat it like a
    // session request. Non-browser clients send no Origin and pass through.
    const ambientOwner = authMode() === "single" && !req.headers.authorization;
    if (!hasSessionCookie && !ambientOwner) return next(); // API-key auth path — no CSRF risk.

    const origin = (req.headers.origin as string | undefined) ?? "";
    const referer = (req.headers.referer as string | undefined) ?? "";
    const check = origin || referer;
    if (!check && ambientOwner && !hasSessionCookie) return next();
    if (!check) {
      res.status(403).json({
        statusCode: 403,
        error: "CSRF: missing Origin/Referer on session-cookie request",
      });
      return;
    }

    if (isTrustedOrigin(check, trustedOrigins(configured))) return next();

    res.status(403).json({
      statusCode: 403,
      error: `CSRF: origin ${check} not in trusted list`,
    });
  };
}

export function isTrustedOrigin(headerValue: string, configured: string[]): boolean {
  let origin: string;
  try {
    origin = new URL(headerValue).origin;
  } catch {
    return false;
  }
  if (configured.length > 0) return configured.includes(origin);
  // Dev default: allow localhost/127.0.0.1 on any port.
  try {
    const { hostname } = new URL(origin);
    return hostname === "localhost" || hostname === "127.0.0.1";
  } catch {
    return false;
  }
}

/** Configured origins, plus the console origin from `MAVIO_WEB_URL` when set. */
export function trustedOrigins(configured: string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const out = [...configured];
  if (env.MAVIO_WEB_URL) {
    try {
      out.push(new URL(env.MAVIO_WEB_URL).origin);
    } catch {
      // ignore malformed MAVIO_WEB_URL
    }
  }
  return out;
}

/**
 * CORS origin policy. Multi-user mode keeps reflecting any origin (session
 * cookies are SameSite=lax and unsafe requests pass the CSRF check above). In
 * single-user mode an uncredentialed read would return the owner's data to any
 * site, so only trusted origins may read responses.
 */
export function corsOrigin(env: NodeJS.ProcessEnv = process.env) {
  if (authMode(env) !== "single") return true;
  const configured = (env.MAVIO_TRUSTED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const trusted = trustedOrigins(configured, env);
  return (origin: string | undefined, cb: (err: Error | null, allow?: boolean) => void): void => {
    cb(null, !origin || isTrustedOrigin(origin, trusted));
  };
}
