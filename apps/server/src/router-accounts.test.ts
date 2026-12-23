import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NotFoundError } from "@mavio/core";
import { RouterService } from "./router.service.js";

/** Any-call stub. `then` is undefined so awaiting it does not hang. */
const anyStub = (): any =>
  new Proxy(function () {}, {
    get: (_t, prop) => (prop === "then" ? undefined : anyStub()),
    apply: () => anyStub(),
  });

const ACCOUNTS: Record<string, { id: string; label: string; enabled: boolean; isDefault: boolean; transportOverrides: Record<string, unknown> }> = {
  acc_a: { id: "acc_a", label: "prod", enabled: true, isDefault: true, transportOverrides: { url: "https://a-bad.example" } },
  acc_b: { id: "acc_b", label: "staging", enabled: true, isDefault: false, transportOverrides: { url: "https://b.example" } },
  acc_off: { id: "acc_off", label: "old", enabled: false, isDefault: false, transportOverrides: {} },
};

function build(opts: { rateLimitRpm?: number } = {}) {
  const descriptor = {
    id: "grafana",
    name: "Grafana",
    sourceType: "manual",
    transport: { type: "http", url: "https://base.example" },
    approvalStatus: "approved",
    metadata: { rateLimitRpm: opts.rateLimitRpm ?? 0 },
  };
  const registry = {
    get: vi.fn(async (id: string) => {
      if (id !== "grafana") throw new NotFoundError(`server ${id}`);
      return descriptor;
    }),
    accounts: {
      resolve: vi.fn(async (_serverId: string, accountId?: string) => {
        const id = accountId ?? "acc_a";
        const acc = ACCOUNTS[id];
        if (!acc) throw new NotFoundError(`account ${id} on server grafana`);
        return acc;
      }),
    },
  };
  const upstream = {
    resolveForDispatch: vi.fn(async () => ({ kind: "skip" as const })),
    connectionStatus: vi.fn(),
  };
  const transports = { acquire: vi.fn() };
  const config = { router: { circuitBreaker: { failureThreshold: 1, resetMs: 60_000 } }, builtin: { enabled: false, tools: {} } };
  const router: any = new RouterService(
    registry as any,
    transports as any,
    anyStub(),
    { onEvent: vi.fn() } as any,
    anyStub(),
    anyStub(),
    config as any,
    anyStub(),
    anyStub(),
    anyStub(),
    anyStub(),
    anyStub(),
    anyStub(),
    upstream as any,
    anyStub(),
    anyStub(),
    { intercepts: false } as any,
    {} as any,
    {} as any,
  );
  vi.spyOn(router, "authorizeTool").mockResolvedValue({ allowed: true });
  vi.spyOn(router, "loadCapabilities").mockResolvedValue({ tools: [{ name: "query", inputSchema: { type: "object" } }] });
  const dispatch = vi.spyOn(router, "dispatchByKind");
  return { router, registry, upstream, transports, dispatch };
}

const frame = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/call", params: {} });

describe("account isolation in the router", () => {
  it("a failing account trips its own breaker; other accounts keep working", async () => {
    const { router, dispatch } = build();
    dispatch.mockImplementation(async (desc: any) => {
      if (desc.transport.url === "https://a-bad.example") throw new Error("boom");
      return { result: "ok", isError: false };
    });

    const first = await router.callTool(frame(1), "grafana@acc_a.query", {}, undefined);
    expect(first.error).toBeDefined();

    // acc_a breaker is now open (failureThreshold 1): refused without dispatching.
    const callsBefore = dispatch.mock.calls.length;
    const blocked = await router.callTool(frame(2), "grafana@acc_a.query", {}, undefined);
    expect(blocked.error).toBeDefined();
    expect(dispatch.mock.calls.length).toBe(callsBefore);

    // acc_b is untouched by acc_a's failures.
    const other = await router.callTool(frame(3), "grafana@acc_b.query", {}, undefined);
    expect(other.error).toBeUndefined();
    expect(other.result).toBeDefined();
  });

  it("rate limit is counted per account, not per server", async () => {
    const { router, dispatch } = build({ rateLimitRpm: 1 });
    dispatch.mockResolvedValue({ result: "ok", isError: false });
    const seen = new Map<string, number>();
    router.limiter = {
      check: vi.fn(async (scope: string) => {
        const n = (seen.get(scope) ?? 0) + 1;
        seen.set(scope, n);
        return { allowed: n <= 1, resetAt: 0 };
      }),
    };

    const a1 = await router.callTool(frame(1), "grafana@acc_a.query", {}, undefined);
    const a2 = await router.callTool(frame(2), "grafana@acc_a.query", {}, undefined);
    const b1 = await router.callTool(frame(3), "grafana@acc_b.query", {}, undefined);

    expect(a1.error).toBeUndefined();
    expect(a2.error?.code).toBe(-32011);
    expect(b1.error).toBeUndefined();
    expect([...seen.keys()].sort()).toEqual(["grafana@acc_a:anon", "grafana@acc_b:anon"]);
  });

  it("refuses a disabled account and an unknown account", async () => {
    const { router, dispatch } = build();
    const off = await router.callTool(frame(1), "grafana@acc_off.query", {}, undefined);
    expect(off.error?.code).toBe(-32002);
    const unknown = await router.callTool(frame(2), "grafana@acc_nope.query", {}, undefined);
    expect(unknown.error?.code).toBe(-32001);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("plain serverId.tool still resolves to the default account", async () => {
    const { router, dispatch, registry } = build();
    dispatch.mockResolvedValue({ result: "ok", isError: false });
    const res = await router.callTool(frame(1), "grafana.query", {}, undefined);
    expect(res.error).toBeUndefined();
    expect(registry.accounts.resolve).toHaveBeenLastCalledWith("grafana", undefined);
  });
});

describe("probeAccount", () => {
  afterEach(() => vi.useRealTimers());

  it("reports ok with tool count when the account answers tools/list", async () => {
    const { router, transports } = build();
    const close = vi.fn(async () => undefined);
    transports.acquire.mockResolvedValue({
      send: vi.fn(async (f: any) => ({ jsonrpc: "2.0", id: f.id, result: { tools: [{}, {}, {}] } })),
      close,
    });
    const res = await router.probeAccount(undefined, "grafana", "acc_b");
    expect(res.ok).toBe(true);
    expect(res.toolCount).toBe(3);
    expect(res.accountId).toBe("acc_b");
    expect(close).toHaveBeenCalled();
    // Probed the staging endpoint, not the server default.
    const opened = transports.acquire.mock.calls[0]?.[0] as { url?: string } | undefined;
    expect(opened?.url).toBe("https://b.example");
  });

  it("does not open a connection when the caller still has to connect", async () => {
    const { router, upstream, transports } = build();
    upstream.resolveForDispatch.mockResolvedValue({ kind: "credential_required", serverId: "grafana", label: "API key" } as any);
    const res = await router.probeAccount(undefined, "grafana", "acc_b");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("credential_required");
    expect(transports.acquire).not.toHaveBeenCalled();
  });

  it("reports a timeout instead of hanging", async () => {
    vi.useFakeTimers();
    const { router, transports } = build();
    transports.acquire.mockReturnValue(new Promise(() => undefined));
    const pending = router.probeAccount(undefined, "grafana", "acc_b");
    await vi.advanceTimersByTimeAsync(10_001);
    const res = await pending;
    expect(res.ok).toBe(false);
    expect(res.code).toBe("timeout");
  });
});

beforeEach(() => vi.clearAllMocks());
