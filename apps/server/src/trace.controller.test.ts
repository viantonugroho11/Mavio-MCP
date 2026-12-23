import { describe, expect, it, vi } from "vitest";
import type { Request } from "express";
import type { PolicyEngine, ResourceRef } from "@mavio/rbac";
import { TraceController } from "./trace.controller.js";

const trace = { id: "t1", workspaceId: "default", serverId: "grafana", toolName: "query", clientRequest: { args: { q: 1 } } };

function build(allowServer: string, args: Record<string, unknown> = { q: 1 }) {
  const repo = { get: vi.fn(async (id: string) => (id === "t1" ? { ...trace, clientRequest: { args } } : null)) };
  const router = { invokeAndReturn: vi.fn(async () => ({ result: "ok" })) };
  const policy = {
    can: vi.fn(async (_p: unknown, _a: unknown, r: ResourceRef) => ({ allowed: r.server === allowServer, reason: "" })),
  };
  const controller = new TraceController(repo as never, router as never, policy as unknown as PolicyEngine);
  const req = { principal: { id: "u1", type: "user", workspaceId: "default", scopes: [] } } as unknown as Request;
  return { controller, router, req };
}

describe("TraceController authorization", () => {
  it("checks the trace's own server, not the trace id", async () => {
    const ok = build("grafana");
    expect((await ok.controller.get("t1", ok.req)).id).toBe("t1");
    const other = build("t1");
    await expect(other.controller.get("t1", other.req)).rejects.toThrow(/not found/);
    await expect(other.controller.replay("t1", other.req)).rejects.toThrow(/not found/);
    expect(other.router.invokeAndReturn).not.toHaveBeenCalled();
  });

  it("replays an authorized trace but refuses redacted arguments", async () => {
    const ok = build("grafana");
    expect(await ok.controller.replay("t1", ok.req)).toEqual({ result: "ok" });
    const redacted = build("grafana", { token: "[REDACTED]" });
    await expect(redacted.controller.replay("t1", redacted.req)).rejects.toThrow(/redacted/);
  });
});
