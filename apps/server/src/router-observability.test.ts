import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MavioMetrics } from "@mavio/observability";
import { PluginError } from "@mavio/plugin";
import type { Principal } from "@mavio/core";
import { McpSessionStore } from "./mcp-session.store.js";
import { RouterService } from "./router.service.js";

let server: Server;
let baseUrl = "";
let reply: { status?: number; type?: string; body: string };
let hits = 0;
beforeAll(async () => {
  server = createServer((_req, res) => {
    hits++;
    res.writeHead(reply.status ?? 200, { "content-type": reply.type ?? "application/json" }).end(reply.body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((r) => server.close(r)));

const TOOLS = [
  {
    name: "get",
    inputSchema: { type: "object", "x-mavio-http": { method: "GET", path: "/pets/{id}" } },
    outputSchema: { type: "object", required: ["name"], properties: { name: { type: "string" } }, "x-mavio-status": "200" },
  },
  { name: "drop", inputSchema: { type: "object", "x-mavio-http": { method: "DELETE", path: "/pets" } } },
];
const admin: Principal = { id: "admin", type: "service", workspaceId: "default", scopes: ["*"] };
const viaApp = (scopes: string[], maxEffect = "write"): Principal => ({
  id: "u1", type: "user", workspaceId: "default", scopes: [],
  attributes: { space: { appId: "app1", grantId: "g1", scopes, maxEffect, appActive: true } },
});

function build(over: { url?: string; trace?: boolean; router?: Record<string, unknown>; intercept?: (call: any, next: any) => any } = {}) {
  const descriptor = {
    id: "pets", workspaceId: "default", name: "Pets", sourceType: "openapi", approvalStatus: "approved",
    transport: { type: "http", baseUrl: over.url ?? baseUrl }, metadata: { trace: { enabled: over.trace ?? false } },
  };
  const metrics = new MavioMetrics();
  const audit: any[] = [];
  const traces: any[] = [];
  const sessions = new McpSessionStore();
  const can = vi.fn(async () => ({ allowed: true, reason: "" }));
  const router: any = new RouterService(
    { get: async () => descriptor, accounts: { resolve: async () => ({ id: "a", enabled: true, transportOverrides: {} }), list: async () => [] } } as any,
    {} as any,
    { getServerList: async () => [descriptor], getCapabilities: async () => ({ tools: TOOLS }) } as any,
    { onEvent: vi.fn() } as any, {} as any, { can } as any,
    { router: { circuitBreaker: { failureThreshold: 1, resetMs: 60_000 }, ...over.router }, builtin: { enabled: false, tools: {} } } as any,
    {} as any, metrics, {} as any, {} as any, {} as any,
    { log: (r: unknown) => audit.push(r) } as any,
    { resolveForDispatch: async () => ({ kind: "skip" }), connectionStatus: async () => ({ connected: true, providerId: null }) } as any,
    { insert: async (t: unknown) => void traces.push(t) } as any,
    sessions,
    { intercepts: over.intercept !== undefined, intercept: (call: any, next: any) => over.intercept!(call, (args?: any) => next(args ?? call.arguments)) } as any,
    { mayRead: async () => true } as any,
    {} as any,
  );
  return { router, metrics, audit, traces, sessions, can };
}

beforeEach(() => {
  reply = { body: '{"name":"Rex"}' };
  hits = 0;
});

describe("Space attribution (ADR-030)", () => {
  it("records app and grant in audit rows, traces and metrics", async () => {
    const { router, audit, metrics, traces } = build({ trace: true });
    await router.invokeAndReturn("pets.get", { id: 1 }, viaApp(["server:pets"]));
    expect(audit[0]).toMatchObject({ actorId: "u1", outcome: "ok", metadata: { spaceAppId: "app1", spaceGrantId: "g1" } });
    expect(traces[0].clientRequest).toMatchObject({ spaceAppId: "app1" });
    expect(await metrics.render()).toContain('mavio_space_invocations_total{app="app1",outcome="ok"} 1');
  });

  it("audits a call outside the grant as denied", async () => {
    const { router, audit } = build();
    const res = await router.invokeAndReturn("pets.get", { id: 1 }, viaApp(["server:other"]));
    expect(res.error.code).toBe(-32003);
    expect(audit).toEqual([expect.objectContaining({ outcome: "denied", metadata: expect.objectContaining({ spaceAppId: "app1" }) })]);
    expect(hits).toBe(0);
  });

  it("keeps an app within its grant even when it runs as an administrator", async () => {
    const { router } = build();
    const p = { ...viaApp(["server:pets"]), scopes: ["*"] };
    expect((await router.invokeAndReturn("pets.drop", {}, p)).error.code).toBe(-32003);
    expect((await router.listVisibleTools(p)).map((t: any) => t.name)).toEqual(["pets.get"]);
  });

  it("says nothing about an app for a direct call", async () => {
    const { router, audit } = build();
    await router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(audit[0].metadata).not.toHaveProperty("spaceAppId");
  });

  it("gives the policy engine the tool's effect", async () => {
    const { router, can } = build();
    await router.invokeAndReturn("pets.drop", {}, { ...admin, scopes: [] });
    expect(can).toHaveBeenCalledWith(expect.anything(), "tool:invoke", expect.objectContaining({ tool: "drop", effect: "destructive" }));
  });
});

describe("plugin middleware (ADR-008)", () => {
  it("sees allowed calls only, and never the credentials", async () => {
    const intercept = vi.fn((call: any, next: any) => next({ ...call.arguments, id: 2 }));
    const { router } = build({ intercept });
    expect((await router.invokeAndReturn("pets.get", { id: 1 }, viaApp(["server:other"]))).error.code).toBe(-32003);
    expect(intercept).not.toHaveBeenCalled();
    expect((await router.invokeAndReturn("pets.get", { id: 1 }, admin)).result.isError).toBe(false);
    expect(intercept.mock.calls[0]![0]).toEqual({ server: "pets", tool: "get", arguments: { id: 1 }, principal: { id: "admin", type: "service" } });
  });

  it("gives the caller the changed result, and says so in the trace", async () => {
    const { router, traces } = build({
      trace: true,
      intercept: async (_c, next) => ({ ...(await next()), result: { name: "***" } }),
    });
    expect((await router.invokeAndReturn("pets.get", { id: 1 }, admin)).result.content[0].text).toBe('{"name":"***"}');
    expect(traces[0]).toMatchObject({ backendResponse: { body: { name: "Rex" } }, clientResponse: { result: { name: "***" } }, failStage: null });
  });

  it("does not blame the backend for a blocked call or a broken plugin", async () => {
    const blocked = build({ intercept: async () => ({ result: "blocked", isError: true }) });
    expect((await blocked.router.invokeAndReturn("pets.get", { id: 1 }, admin)).result.isError).toBe(true);
    expect(blocked.traces[0].failStage).toBe("transform_request");

    let broken = true;
    const down = build({ intercept: async (_c, next) => { if (broken) throw new PluginError("plugin x is down"); return next(); } });
    expect((await down.router.invokeAndReturn("pets.get", { id: 1 }, admin)).error.message).toContain("plugin x is down");
    expect(down.traces[0].failStage).toBe("transform_request");
    expect(hits).toBe(0);
    expect(await down.metrics.render()).not.toContain('mavio_upstream_errors_total{server="pets"');
    // failureThreshold is 1: a failure counted against the backend would refuse this one.
    broken = false;
    expect((await down.router.invokeAndReturn("pets.get", { id: 1 }, admin)).result.isError).toBe(false);
  });

  it("keeps the kind of an upstream error that passed through a plugin", async () => {
    const { router } = build({ intercept: async (_c, next) => { try { return await next(); } catch { throw new PluginError("lost"); } } });
    expect((await router.invokeAndReturn("pets.get", {}, admin)).error.code).toBe(-32602);
  });
});

describe("fail stages (ADR-020)", () => {
  it("transform_request: bad arguments never reach the backend or its breaker", async () => {
    const { router, traces } = build();
    const bad = await router.invokeAndReturn("pets.get", {}, admin);
    expect(bad.error).toMatchObject({ code: -32602, message: expect.stringContaining("id") });
    expect(traces[0].failStage).toBe("transform_request");
    expect(hits).toBe(0);
    // failureThreshold is 1, so a counted failure would refuse this one.
    expect((await router.invokeAndReturn("pets.get", { id: 1 }, admin)).error).toBeUndefined();
  });

  it("backend: an HTTP error, and a refused connection with the request kept", async () => {
    reply = { status: 500, body: '{"e":1}' };
    const a = build();
    await a.router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(a.traces[0]).toMatchObject({ failStage: "backend", backendResponse: { status: 500 } });

    const b = build({ url: "http://127.0.0.1:1" });
    await b.router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(b.traces[0]).toMatchObject({ failStage: "backend", backendRequest: { url: "http://127.0.0.1:1/pets/1" } });
    expect(await b.metrics.render()).toContain('mavio_breaker_state{server="pets"} 2');
  });

  it("transform_response: a body that is not the JSON it claims to be", async () => {
    reply = { body: "<html>" };
    const { router, traces } = build();
    expect((await router.invokeAndReturn("pets.get", { id: 1 }, admin)).result.isError).toBe(false);
    expect(traces[0].failStage).toBe("transform_response");
  });

  it("schema_validate: counts drift always, stores a trace only when tracing is on", async () => {
    reply = { body: '{"fullName":"Rex"}' };
    const off = build();
    await off.router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(off.traces).toHaveLength(0);
    expect(await off.metrics.render()).toContain('mavio_schema_drift_total{server="pets",tool="get"} 1');

    const on = build({ trace: true });
    await on.router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(on.traces[0]).toMatchObject({ failStage: "schema_validate", schemaDiff: { missing: ["$.name"], undeclared: ["$.fullName"] } });
  });

  it("ignores a response with a status the schema does not describe", async () => {
    reply = { status: 202, body: '{"queued":true}' };
    const { router, traces } = build({ trace: true });
    await router.invokeAndReturn("pets.get", { id: 1 }, admin);
    expect(traces[0]).toMatchObject({ failStage: null, schemaDiff: null });
  });

  it("treats an upstream MCP result marked isError as a backend failure", async () => {
    const { router, traces } = build();
    router.transports = { acquire: async () => ({ send: async () => ({ result: { content: [], isError: true } }), close: async () => undefined }) };
    const out = await router.dispatchNativeMcp({ transport: {} }, "x", {}, {});
    expect(out.isError).toBe(true);
    expect(traces).toHaveLength(0);
  });
});

describe("tool surface (ADR-029)", () => {
  const list = async (router: any, principal = admin, sid?: string) =>
    (await router.handle({ jsonrpc: "2.0", id: 1, method: "tools/list" }, principal, sid)).result.tools;

  it("lists every tool by default, without output schemas", async () => {
    const tools = await list(build().router);
    expect(tools.map((t: any) => t.name)).toEqual(["pets.get", "pets.drop"]);
    expect(tools[0]).not.toHaveProperty("outputSchema");
  });

  it("lists the four meta-tools in meta mode; a principal override wins", async () => {
    const { router } = build({ router: { toolSurface: "meta", toolSurfaceByPrincipal: { u2: "flat" } } });
    expect((await list(router)).map((t: any) => t.name)).toEqual(["mavio_list_servers", "mavio_search_tools", "mavio_get_tool_schema", "mavio_execute_tools"]);
    expect(await list(router, { ...admin, id: "u2" })).toHaveLength(2);
    expect((await router.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }, admin)).result.instructions).toContain("mavio_search_tools");
  });

  it("auto switches above the threshold and stays fixed for the session", async () => {
    const { router, sessions } = build({ router: { toolSurface: "auto", metaThreshold: 1 } });
    sessions.register("s", "streamable-http", "admin");
    await router.handle({ jsonrpc: "2.0", id: 1, method: "initialize" }, admin, "s");
    router.routerConfig = { ...router.routerConfig, metaThreshold: 100 };
    expect(await list(router, admin, "s")).toHaveLength(4);
    expect(await list(router, admin)).toHaveLength(2);
  });

  it("runs execute_tools steps through the normal checks, counting each in the session", async () => {
    const { router, sessions, audit } = build();
    sessions.register("s", "streamable-http", "admin");
    const res = await router.handle(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mavio_execute_tools", arguments: { executions: [{ tool: "pets.get", args: { id: 1 } }, { tool: "mavio_search_tools" }, { tool: "pets.nope" }] } } },
      admin, "s",
    );
    expect(JSON.parse(res.result.content[0].text).results).toEqual([
      { result: { name: "Rex" } },
      expect.objectContaining({ error: "INVALID_ARGUMENTS" }),
      expect.objectContaining({ error: "TOOL_NOT_FOUND" }),
    ]);
    expect(sessions.get("s")?.callCount).toBe(1);
    expect(audit[0].metadata).toMatchObject({ sessionId: "s", metaStep: 0, metaRunId: expect.any(String) });
  });

  it("denies a step the caller may not run", async () => {
    const { router } = build();
    const res = await router.handle(
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "mavio_execute_tools", arguments: { executions: [{ tool: "pets.drop" }] } } },
      viaApp(["server:pets"]),
    );
    expect(JSON.parse(res.result.content[0].text).results[0].error).toBe("FORBIDDEN");
    expect(hits).toBe(0);
  });
});
