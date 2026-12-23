import { describe, expect, it, vi } from "vitest";
import { EventsController } from "./events.controller.js";

function build(route: Record<string, unknown> = {}) {
  const dispatcher = { dispatch: vi.fn(async () => ({ outcome: "ok", correlationId: "c" })) };
  const supervisor = { routesChanged: vi.fn(async () => undefined) };
  const routes = {
    get: async () => ({ id: "r", sourceType: "webhook", auth: { type: "none" }, ...route }),
    create: vi.fn(async (r: any) => ({ ...r, approvalStatus: "pending" })),
    approve: async () => route,
    reject: async () => route,
  };
  const c = new EventsController(routes as any, { logFromRequest: vi.fn() } as any, dispatcher as any, supervisor as any, new Map([["kafka", vi.fn()]]) as any);
  return { c, dispatcher, supervisor, routes };
}
const req = { headers: {}, header: () => undefined } as any;
const body = (over: Record<string, unknown>) => ({ id: "r", workspaceId: "w", projectId: "p", name: "r", principalId: "u", mcpTarget: { serverId: "s", toolName: "t" }, ...over }) as any;

describe("EventsController", () => {
  it("does not let a broker route be called over HTTP", async () => {
    const { c, dispatcher } = build({ sourceType: "kafka" });
    await expect(c.ingest("r", {}, req)).rejects.toThrow("not a webhook route");
    expect(dispatcher.dispatch).not.toHaveBeenCalled();
  });

  it.each([
    [{ sourceType: "nats", match: { topic: "a" } }, "events.nats"],
    [{ sourceType: "kafka", match: {} }, "match.topic"],
    [{ sourceType: "kafka", match: { topic: "a", filter: "oops" } }, "path=value"],
  ])("refuses the broker route %j", async (over, message) => {
    const { c, routes } = build();
    await expect(c.submit(body(over), req)).rejects.toThrow(message);
    expect(routes.create).not.toHaveBeenCalled();
  });

  it("tells the consumers about every change", async () => {
    const { c, supervisor } = build();
    await c.submit(body({ sourceType: "kafka", match: { topic: "a" } }), req);
    await c.approve("r", req);
    await c.reject("r", {}, req);
    expect(supervisor.routesChanged).toHaveBeenCalledTimes(3);
  });
});
