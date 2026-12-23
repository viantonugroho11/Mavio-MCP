import type { Request } from "express";
import { parseCookie } from "cookie";
import type { Principal } from "@mavio/core";
import { UnauthorizedError } from "@mavio/core";
import type { RbacRepository, SpaceRepository } from "@mavio/registry";
import { SPACE_TOKEN_PREFIX } from "@mavio/registry";
import type { SessionStore } from "./session.store.js";
import { mtlsPrincipal, trustedHeaderPrincipal } from "./federated-auth.js";
import { authMode, devOpen, singleUserPrincipal } from "./auth-mode.js";

export interface ResolveOptions {
  strict?: boolean;
  sessions?: SessionStore;
  /** ADR-030: resolves `mst_*` Space access tokens when provided. */
  space?: SpaceRepository;
}

const COOKIE_NAME = "mavio_sid";

export async function resolvePrincipalFromRequest(
  req: Request,
  rbac: RbacRepository,
  opts: ResolveOptions = {},
): Promise<Principal | undefined> {
  // 0. Federated identity — trusted proxy header or direct mTLS peer cert.
  const federated = trustedHeaderPrincipal(req) ?? mtlsPrincipal(req);
  if (federated) return federated;

  // 1. Session cookie (web console).
  if (opts.sessions) {
    const cookieHeader = req.headers.cookie;
    const sid = cookieHeader ? parseCookie(cookieHeader)[COOKIE_NAME] : undefined;
    if (sid) {
      const session = await opts.sessions.read(sid);
      if (session) {
        return {
          id: session.principalId,
          type: "user",
          workspaceId: session.workspaceId,
          scopes: [],
        };
      }
    }
  }

  // 2. Bearer token (admin key, Space tokens, API keys).
  const header = req.header("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1];
  const adminKey = process.env.MAVIO_ADMIN_API_KEY;

  if (token && adminKey && token === adminKey) {
    return { id: "admin", type: "service", workspaceId: "default", scopes: ["*"] };
  }
  // ADR-030: a Space token is only ever resolved as a Space token.
  if (token?.startsWith(SPACE_TOKEN_PREFIX)) {
    const resolved = opts.space ? await opts.space.resolveToken(token) : null;
    if (resolved) {
      return {
        id: resolved.principalId,
        type: resolved.principalType,
        workspaceId: resolved.workspaceId,
        scopes: [],
        attributes: { space: resolved.space },
      };
    }
    if (opts.strict) throw new UnauthorizedError("invalid space token");
    return undefined;
  }
  if (token) {
    const stored = await rbac.findByApiKey(token);
    if (stored) {
      return { id: stored.id, type: stored.type, workspaceId: stored.workspaceId, scopes: [] };
    }
  }
  // Single-user mode: no credential at all means the owner. A credential that
  // was sent but did not match is still an error below.
  if (!token && authMode() === "single") return singleUserPrincipal();
  // Explicit development opt-in; a wrong credential is still rejected.
  if (!token && devOpen()) {
    return { id: "dev", type: "service", workspaceId: "default", scopes: ["*"] };
  }
  if (opts.strict) throw new UnauthorizedError("invalid api key");
  return undefined;
}
