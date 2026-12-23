import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsumerOptions } from "@mavio/event-adapters";
import { EventBridgeSupervisor } from "./event-bridge.supervisor.js";
import { matchesFilter, parseFilter } from "./event-filter.js";

const route = (id: string, over: Record<string, unknown> = {}) => ({ id, sourceType: "kafka", match: { topic: "orders" }, updatedAt: "1", ...over });

function build(routes: any[]) {
  const live = new Map<string, ConsumerOptions>();
  const startError = { current: null as Error | null };
  let onEvent: (e: any) => void = () => undefined;
  const bus = { onEvent: (fn: any) => { onEvent = fn; }, publish: vi.fn(async () => undefined) };
  const dispatch = vi.fn(async (_i: any): Promise<any> => ({ outcome: "ok" }));
  const factory = (opts: ConsumerOptions) => ({
    start: async () => { if (startError.current) throw startError.current; live.set(opts.name, opts); },
    stop: async () => void live.delete(opts.name),
  });
  const state = { routes };
  const supervisor = new EventBridgeSupervisor(
    { list: async () => state.routes } as any, new Map([["kafka", factory]]), { dispatch } as any, bus as any,
    { events: { consumerPrefix: "mavio" } } as any,
  );
  return { supervisor, live, dispatch, bus, state, startError, emit: (e: any) => onEvent(e) };
}

afterEach(() => vi.restoreAllMocks());

describe("EventBridgeSupervisor", () => {
  it("follows routes as they are approved, edited and withdrawn", async () => {
    const t = build([route("a")]);
    await t.supervisor.reconcile();
    expect([...t.live.keys()]).toEqual(["mavio.a"]);

    t.state.routes = [route("a", { updatedAt: "2", match: { topic: "refunds" } }), route("b"), route("hook", { sourceType: "webhook" })];
    await t.supervisor.reconcile();
    expect([...t.live.values()].map((o) => `${o.name} ${o.topic}`).sort()).toEqual(["mavio.a refunds", "mavio.b orders"]);

    t.state.routes = [];
    await t.supervisor.reconcile();
    expect(t.live.size).toBe(0);
  });

  it("applies a change made on another replica", async () => {
    const t = build([]);
    t.supervisor.onApplicationBootstrap();
    t.state.routes = [route("a")];
    t.emit({ kind: "event-routes" });
    await vi.waitFor(() => expect(t.live.size).toBe(1));
    await t.supervisor.stop();
    expect(t.live.size).toBe(0);
  });

  it("starts again a consumer that failed to start or stopped by itself", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = build([route("a")]);
    t.startError.current = new Error("broker down");
    await t.supervisor.reconcile();
    expect(t.live.size).toBe(0);
    t.startError.current = null;
    await t.supervisor.reconcile();
    t.live.get("mavio.a")!.onStopped("crashed");
    await vi.waitFor(() => expect(t.live.size).toBe(0));
    await t.supervisor.reconcile();
    expect(t.live.size).toBe(1);
  });

  it("repeats a message only when the tool did not run", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const t = build([route("a")]);
    await t.supervisor.reconcile();
    const handle = (): Promise<string> => t.live.get("mavio.a")!.handle({ id: "kafka:orders/0/7", body: { a: 1 } });
    expect(await handle()).toBe("done");
    expect(t.dispatch).toHaveBeenCalledWith(expect.objectContaining({ routeId: "a", correlationId: "kafka:orders/0/7" }));
    const cases: Array<[any, string]> = [
      [{ outcome: "schema_invalid" }, "done"],
      [{ outcome: "not_ready" }, "retry"],
      [{ outcome: "error", frame: { error: { code: -32010, message: "open" } } }, "retry"],
      [{ outcome: "error", frame: { error: { code: -32000, message: "timeout" } } }, "done"],
      [{ outcome: "error", frame: { error: { code: -32003, message: "denied" } } }, "done"],
    ];
    for (const [result, verdict] of cases) {
      t.dispatch.mockResolvedValueOnce(result);
      expect(await handle()).toBe(verdict);
    }
    t.dispatch.mockRejectedValueOnce(new Error("database away"));
    expect(await handle()).toBe("retry");
  });

  it("skips messages the filter leaves out", async () => {
    const t = build([route("a", { match: { topic: "orders", filter: "type=created" } })]);
    await t.supervisor.reconcile();
    expect(await t.live.get("mavio.a")!.handle({ id: "1", body: { type: "deleted" } })).toBe("done");
    expect(t.dispatch).not.toHaveBeenCalled();
  });
});

describe("event filter", () => {
  it("needs every condition to hold", () => {
    const f = parseFilter("type=order.created, data.region=eu");
    expect(matchesFilter(f, { type: "order.created", data: { region: "eu" } })).toBe(true);
    expect(matchesFilter(f, { type: "order.created", data: { region: "us" } })).toBe(false);
    expect(matchesFilter(f, "text")).toBe(false);
    expect(matchesFilter(parseFilter("constructor=x"), {})).toBe(false);
    expect(matchesFilter(parseFilter(undefined), "anything")).toBe(true);
  });
  it("refuses a condition it cannot read", () => {
    expect(() => parseFilter("type")).toThrow("path=value");
  });
});
