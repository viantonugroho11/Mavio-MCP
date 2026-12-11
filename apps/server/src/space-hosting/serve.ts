import crypto from "node:crypto";
import path from "node:path";

/**
 * ADR-034 serving helpers. Pure: no I/O, so each rule is unit-tested directly.
 *
 * Capability URLs: the sandboxed frame has an opaque origin and sends no cookies,
 * so the files it loads are authorized by a MAC in the URL path. The MAC binds the
 * Space name, the viewer, and an expiry, so a leaked URL is useless for another
 * Space or viewer and stops working at `exp`.
 */

export const SIG_DOMAIN = "space-app";

export function signAppUrl(
  secret: string,
  name: string,
  viewerId: string,
  exp: number,
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${SIG_DOMAIN}|${name}|${viewerId}|${exp}`)
    .digest("base64url");
}

/** The sig segment of a `/s/<name>/app/<sig>/...` URL, carrying its expiry. */
export function buildSigSegment(
  secret: string,
  name: string,
  viewerId: string,
  exp: number,
): string {
  return `${exp}.${signAppUrl(secret, name, viewerId, exp)}`;
}

export function verifySigSegment(
  secret: string,
  name: string,
  viewerId: string,
  segment: string,
  now: number,
): boolean {
  const dot = segment.indexOf(".");
  if (dot <= 0) return false;
  const exp = Number(segment.slice(0, dot));
  if (!Number.isSafeInteger(exp) || exp <= now) return false;
  const expected = Buffer.from(signAppUrl(secret, name, viewerId, exp));
  const given = Buffer.from(segment.slice(dot + 1));
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/**
 * Maps a request path (relative to the app root) to a file inside `root`. Returns
 * null for anything that resolves outside it, including encoded traversal.
 */
export function resolveBundlePath(root: string, requestPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(requestPath);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const rel = decoded === "" || decoded.endsWith("/") ? `${decoded}index.html` : decoded;
  const base = path.resolve(root);
  const target = path.resolve(base, "." + path.posix.sep + rel);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

/** Headers on every served file (ADR-034 design sketch). */
export function bundleHeaders(frameAncestors: string): Record<string, string> {
  return {
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "media-src 'self'",
      "font-src 'self'",
      "connect-src 'none'",
      "frame-src 'none'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${frameAncestors}`,
    ].join("; "),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-cache",
  };
}
