import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { Principal } from "@mavio/core";
import { UnauthorizedError } from "@mavio/core";
import type { RbacRepository, SpaceRepository } from "@mavio/registry";
import { RBAC_REPO, SPACE_REPO } from "./rbac.module.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";

/**
 * Authentication for the MCP endpoints. Unlike ApiKeyGuard it accepts Space
 * tokens (the router enforces their grant) and ignores session cookies, so a
 * browser cannot be tricked into calling tools as the signed-in user.
 */
@Injectable()
export class McpAuthGuard implements CanActivate {
  constructor(
    @Inject(RBAC_REPO) private readonly rbac: RbacRepository,
    @Inject(SPACE_REPO) private readonly space: SpaceRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { principal?: Principal }>();
    try {
      req.principal = await resolvePrincipalFromRequest(req, this.rbac, { strict: true, space: this.space });
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) throw err;
    }
    if (req.principal) return true;
    http.getResponse<Response>().setHeader("www-authenticate", 'Bearer realm="mavio"');
    throw new UnauthorizedException("missing or invalid credential");
  }
}
