import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import { NotFoundError, type Principal, type ServerDescriptor } from "@mavio/core";
import { Actions, type Action, type Decision, type PolicyEngine, type ResourceRef } from "@mavio/rbac";
import type { Registry } from "@mavio/registry";
import { POLICY_ENGINE } from "./rbac.module.js";
import { REGISTRY } from "./registry.module.js";
import { AuditService, clientIp } from "./audit.module.js";

export const REQUIRE_PERMISSION = "mavio:requirePermission";

type AuthedRequest = Request & { principal?: Principal; workspaceFilter?: string };
type ResourceResolver = (req: Request) => ResourceRef | ResourceRef[];

export interface PermissionRequirement {
  action: Action;
  resource?: ResourceResolver;
  list?: boolean;
}

/**
 * Without `resource` the endpoint covers the whole server, so a role limited to a
 * workspace is refused. With several resources the caller needs the permission on each.
 */
export const RequirePermission = (action: Action, resource?: ResourceResolver): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_PERMISSION, { action, resource });

/**
 * For lists: a role limited to the caller's workspace is let in too. The handler
 * MUST then pass `workspaceFilter(req)` to its query.
 */
export const RequireListPermission = (action: Action): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRE_PERMISSION, { action, list: true });

/** The only workspace the caller may list, or undefined for all of them. */
export const workspaceFilter = (req: Request): string | undefined => (req as AuthedRequest).workspaceFilter;

/** The server named in the path. The guard adds its workspace and project. */
export const serverParam =
  (name = "id"): ResourceResolver =>
  (req) => ({ server: String(req.params[name]) });

/** For handlers that only touch the caller's own workspace. */
export const ownWorkspace: ResourceResolver = (req) => ({ workspace: (req as AuthedRequest).principal?.workspaceId });

/** Registering an id that exists replaces that server, so the caller needs rights on it as well. */
export const importInBody: ResourceResolver = (req) => {
  const body = (req.body ?? {}) as Partial<ServerDescriptor>;
  return [{ workspace: body.workspaceId, project: body.projectId }, { server: String(body.id) }];
};

/** Like an import, but the server is usable at once. */
export const serverInBody: ResourceResolver = (req) =>
  runsOnHost((req.body ?? {}) as Partial<ServerDescriptor>) ? {} : importInBody(req);

/** Approving or changing a stdio server runs a command on the Mavio host, outside any workspace. */
function runsOnHost(server: Partial<ServerDescriptor>): boolean {
  const spec = (server.metadata as { importSpec?: { body?: { transport?: { type?: string } } } } | undefined)?.importSpec;
  return server.transport?.type === "stdio" || spec?.body?.transport?.type === "stdio";
}

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(POLICY_ENGINE) private readonly engine: PolicyEngine,
    private readonly audit: AuditService,
    @Inject(REGISTRY) private readonly registry: Pick<Registry, "get">,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const requirement =
      this.reflector.get<PermissionRequirement>(REQUIRE_PERMISSION, context.getHandler()) ??
      this.reflector.get<PermissionRequirement>(REQUIRE_PERMISSION, context.getClass());
    if (!requirement) return true;
    const principal = req.principal;
    if (!principal) {
      this.audit.log({
        action: "rbac.deny",
        outcome: "denied",
        metadata: { required: requirement.action, reason: "no principal" },
        ip: clientIp(req),
      });
      throw new ForbiddenException("no principal");
    }
    if (principal.scopes.includes("*")) return true;

    const { decision, resource } = requirement.list
      ? await this.decideList(principal, requirement.action, req)
      : await this.decide(principal, requirement.action, requirement.resource?.(req) ?? {});
    if (!decision.allowed) {
      this.audit.log({
        actorId: principal.id,
        actorType: principal.type,
        action: "rbac.deny",
        resource: { ...resource },
        outcome: "denied",
        metadata: { required: requirement.action, reason: decision.reason },
        ip: clientIp(req),
      });
      throw new ForbiddenException(`denied: ${requirement.action} (${decision.reason})`);
    }
    return true;
  }

  private async decideList(
    principal: Principal,
    action: Action,
    req: AuthedRequest,
  ): Promise<{ decision: Decision; resource: ResourceRef }> {
    const everywhere = await this.engine.can(principal, action, {});
    if (everywhere.allowed) return { decision: everywhere, resource: {} };
    const resource = { workspace: principal.workspaceId };
    const decision = await this.engine.can(principal, action, resource);
    if (decision.allowed) req.workspaceFilter = principal.workspaceId;
    return { decision, resource };
  }

  private async decide(
    principal: Principal,
    action: Action,
    wanted: ResourceRef | ResourceRef[],
  ): Promise<{ decision: Decision; resource: ResourceRef }> {
    const refs = Array.isArray(wanted) ? wanted : [wanted];
    let last: { decision: Decision; resource: ResourceRef } | undefined;
    for (const ref of refs) {
      const resource = await this.locate(ref, action, refs[0]?.workspace ?? principal.workspaceId);
      last = { decision: await this.engine.can(principal, action, resource), resource };
      if (!last.decision.allowed) {
        if (!resource.workspace && (await this.engine.can(principal, action, { ...resource, workspace: principal.workspaceId })).allowed) {
          last.decision = { ...last.decision, reason: "needs a role that is not limited to a workspace" };
        }
        return last;
      }
    }
    return last ?? { decision: { allowed: false, reason: "no resource" }, resource: {} };
  }

  /** Adds the workspace and project of a server that is named only by its id. */
  private async locate(ref: ResourceRef, action: Action, fallbackWorkspace: string): Promise<ResourceRef> {
    if (!ref.server || ref.workspace) return ref;
    let server: ServerDescriptor;
    try {
      server = await this.registry.get(ref.server);
    } catch (err) {
      // Nothing there yet: a new registration, or a path the handler answers with 404.
      if (err instanceof NotFoundError) return { ...ref, workspace: fallbackWorkspace };
      throw err;
    }
    if ((action === Actions.ServerAdmin || action === Actions.ServerApprove) && runsOnHost(server)) return ref;
    return { ...ref, workspace: server.workspaceId, project: server.projectId };
  }
}
