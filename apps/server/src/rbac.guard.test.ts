import "reflect-metadata";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError, type Principal } from "@mavio/core";
import { BUILTIN_ROLES, BuiltinRbacEngine, type ResourceRef } from "@mavio/rbac";
import { Reflector } from "@nestjs/core";
import { RbacGuard, workspaceFilter } from "./rbac.guard.js";
import { AuditController } from "./audit.controller.js";
import { ImportsController } from "./imports.controller.js";
import { PlaygroundController } from "./playground.controller.js";
import { RbacController } from "./principals.controller.js";
import { ServersController } from "./servers.controller.js";
import { SnapshotsController } from "./snapshots.controller.js";
import { SpaceAdminController } from "./space-admin.controller.js";
import { TraceController } from "./trace.controller.js";

const http = { type: "http", baseUrl: "https://x.test" };
const servers: Record<string, object> = {
  mine: { workspaceId: "a", projectId: "p", transport: http },
  theirs: { workspaceId: "b", projectId: "p", transport: http },
  shell: { workspaceId: "a", projectId: "p", transport: { type: "stdio", command: "sh" } },
  hidden: { workspaceId: "a", projectId: "p", transport: http, metadata: { importSpec: { body: { transport: { type: "stdio" } } } } },
};

async function ask(scope: ResourceRef, controller: { prototype: object }, method: string, request: object = {}, role = "admin") {
  const engine = new BuiltinRbacEngine({
    listRoles: async () => BUILTIN_ROLES,
    getRole: async (name) => BUILTIN_ROLES.find((r) => r.name === name) ?? null,
    assignmentsFor: async () => [{ principalId: "u", roleName: role, scope }],
  });
  const registry = {
    get: vi.fn(async (id: string) => {
      if (!servers[id]) throw new NotFoundError(`server ${id}`);
      return { id, ...servers[id] } as never;
    }),
  };
  const principal: Principal = { id: "u", type: "user", workspaceId: "a", scopes: [] };
  const req = { principal, headers: {}, params: {}, ...request };
  const guard = new RbacGuard(new Reflector(), engine, { log: vi.fn() } as never, registry);
  const allowed = await guard
    .canActivate({
      switchToHttp: () => ({ getRequest: () => req }),
      getHandler: () => (controller.prototype as Record<string, unknown>)[method],
      getClass: () => controller,
    } as never)
    .catch((err: Error) => err.message);
  return { allowed, filter: workspaceFilter(req as never) };
}

const inA = { workspace: "a" };
const params = (id: string) => ({ params: { id } });

describe("a role limited to one workspace", () => {
  it.each([
    [ServersController, "list"],
    [ImportsController, "listPending"],
    [TraceController, "list"],
    [PlaygroundController, "list"],
    [PlaygroundController, "export"],
    [PlaygroundController, "get"],
    [PlaygroundController, "replay"],
  ])("lists only that workspace: %o %s", async (controller, method) => {
    expect(await ask(inA, controller, method)).toEqual({ allowed: true, filter: "a" });
    expect(await ask({}, controller, method)).toEqual({ allowed: true, filter: undefined });
    expect((await ask({ workspace: "b" }, controller, method)).allowed).toContain("denied");
  });

  it.each([
    [ServersController, "get"],
    [ServersController, "remove"],
    [SnapshotsController, "list"],
    [ImportsController, "approve"],
  ])("reaches the servers of that workspace only: %o %s", async (controller, method) => {
    expect((await ask(inA, controller, method, params("mine"))).allowed).toBe(true);
    expect((await ask(inA, controller, method, params("theirs"))).allowed).toContain("denied");
    expect((await ask({}, controller, method, params("theirs"))).allowed).toBe(true);
  });

  it("cannot approve or change a server that runs a command on the host", async () => {
    for (const id of ["shell", "hidden"]) {
      expect((await ask(inA, ImportsController, "approve", params(id))).allowed).toContain("not limited to a workspace");
      expect((await ask(inA, ServersController, "remove", params(id))).allowed).toContain("denied");
      expect((await ask(inA, ServersController, "get", params(id))).allowed).toBe(true);
      expect((await ask({}, ImportsController, "approve", params(id))).allowed).toBe(true);
    }
    const body = { id: "new", workspaceId: "a", projectId: "p", transport: { type: "stdio", command: "sh" } };
    expect((await ask(inA, ServersController, "register", { body })).allowed).toContain("denied");
    expect((await ask(inA, ImportsController, "importMcpMirror", { body })).allowed).toBe(true);
  });

  it.each([
    [ServersController, "register"],
    [ImportsController, "importOpenapi"],
  ])("adds servers there, and cannot replace one elsewhere: %o %s", async (controller, method) => {
    const body = (id: string, workspaceId?: string) => ({ body: { id, workspaceId, projectId: "p", transport: http } });
    expect((await ask(inA, controller, method, body("new", "a"))).allowed).toBe(true);
    expect((await ask({ workspace: "b" }, controller, method, body("new", "b"))).allowed).toBe(true);
    expect((await ask(inA, controller, method, body("new", "b"))).allowed).toContain("denied");
    expect((await ask(inA, controller, method, body("new"))).allowed).toContain("denied");
    expect((await ask(inA, controller, method, body("theirs", "a"))).allowed).toContain("denied");
    expect((await ask({}, controller, method, body("theirs", "b"))).allowed).toBe(true);
  });

  it("manages the Space apps of its workspace", async () => {
    expect((await ask(inA, SpaceAdminController, "listApps")).allowed).toBe(true);
    expect((await ask({ workspace: "b" }, SpaceAdminController, "listApps")).allowed).toContain("denied");
  });

  it("cannot use endpoints that cover the whole server, and is told why", async () => {
    for (const [controller, method] of [[RbacController, "issueKey"], [RbacController, "assign"], [AuditController, "list"]] as const) {
      expect((await ask(inA, controller, method)).allowed).toContain("not limited to a workspace");
      expect((await ask({}, controller, method)).allowed).toBe(true);
    }
  });
});

it("lets a role limited to one server or tool use just that", async () => {
  const scope = { workspace: "a", server: "mine" };
  expect((await ask(scope, ServersController, "get", params("mine"), "viewer")).allowed).toBe(true);
  expect((await ask(scope, ServersController, "get", params("shell"), "viewer")).allowed).toContain("denied");
  const run = (tool: string) => ({ body: { server: "mine", tool } });
  expect((await ask({ ...scope, tool: "t" }, PlaygroundController, "invoke", run("t"), "tool.invoker")).allowed).toBe(true);
  expect((await ask({ ...scope, tool: "t" }, PlaygroundController, "invoke", run("u"), "tool.invoker")).allowed).toContain("denied");
});
