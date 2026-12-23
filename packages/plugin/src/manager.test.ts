import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CallOutcome, InterceptedCall } from "@mavio/sdk";
import { NETWORK_ENFORCED } from "./host.js";
import { PluginManager, type PluginManagerOptions, type PluginStateStore } from "./manager.js";

class MemoryStore implements PluginStateStore {
  readonly rows = new Map<string, string>();
  approved(): Promise<Map<string, string>> {
    return Promise.resolve(new Map(this.rows));
  }
  setApproved(name: string, manifest: string | null): Promise<void> {
    if (manifest === null) this.rows.delete(name);
    else this.rows.set(name, manifest);
    return Promise.resolve();
  }
}

const NAME = "@mavio-plugin/demo";
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0).reverse()) await fn();
});

async function setup(
  code: string,
  mavio: unknown,
  opts: Partial<PluginManagerOptions> & { version?: string; cwd?: string } = {},
): Promise<{ manager: PluginManager; store: PluginStateStore & { rows: Map<string, string> }; cwd: string; logs: string[] }> {
  const cwd = opts.cwd ?? (await mkdtemp(join(tmpdir(), "mavio-plugin-")));
  if (!opts.cwd) cleanup.push(() => rm(cwd, { recursive: true, force: true }));
  const dir = join(cwd, "node_modules", "@mavio-plugin", "demo");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: NAME, version: opts.version ?? "1.0.0", type: "module", main: "index.js", mavio }));
  await writeFile(join(dir, "index.js"), code);
  const store = (opts.store as MemoryStore | undefined) ?? new MemoryStore();
  const logs: string[] = [];
  const manager = new PluginManager({ ...opts, store, cwd, log: (_l, m) => logs.push(m) });
  cleanup.push(() => manager.close());
  await manager.discover();
  return { manager, store, cwd, logs };
}

const MIDDLEWARE = { mavioApi: "^2.0.0", contributes: { middleware: ["guard"] }, permissions: ["tool:intercept"] };
const guard = (body: string): string =>
  `export const mavioPlugin = { activate(ctx) { ctx.registerMiddleware("guard", async (call, next) => { ${body} }); } };`;
const call: InterceptedCall = { server: "s", tool: "t", arguments: { a: 1 }, principal: { id: "u", type: "user" } };
const echo = (args: Record<string, unknown>): Promise<CallOutcome> => Promise.resolve({ result: args, isError: false });

describe("PluginManager", () => {
  it("runs no plugin code until the plugin is enabled", async () => {
    const { manager, logs } = await setup(`console.log("LOADED"); ${guard("return next();")}`, MIDDLEWARE);
    await manager.sync();
    expect(manager.list()[0]?.status).toBe("disabled");
    expect(manager.intercepts).toBe(false);
    expect(logs.join()).not.toContain("LOADED");
    await manager.enable(NAME);
    expect(manager.list()[0]?.status).toBe("running");
    await vi.waitFor(() => expect(logs.join()).toContain("LOADED"));
  });

  it("lets middleware change arguments and results, or block the call", async () => {
    const { manager } = await setup(
      guard(`if (call.tool === "blocked") return { result: "no", isError: true };
             const out = await next({ ...call.arguments, b: 2 }); return { result: { got: out.result, who: call.principal.id }, isError: false };`),
      MIDDLEWARE,
    );
    await manager.enable(NAME);
    expect(await manager.intercept(call, echo)).toEqual({ result: { got: { a: 1, b: 2 }, who: "u" }, isError: false });
    const dispatch = vi.fn(echo);
    expect(await manager.intercept({ ...call, tool: "blocked" }, dispatch)).toEqual({ result: "no", isError: true });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("dispatches once even if middleware calls next twice", async () => {
    const { manager } = await setup(guard("await next(); return next();"), MIDDLEWARE);
    await manager.enable(NAME);
    const dispatch = vi.fn(echo);
    await expect(manager.intercept(call, dispatch)).rejects.toThrow("already called");
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("fails the call when the plugin crashes, then starts it again", async () => {
    const { manager } = await setup(guard(`if (call.tool === "crash") process.exit(3); return next();`), MIDDLEWARE);
    await manager.enable(NAME);
    const dispatch = vi.fn(echo);
    await expect(manager.intercept({ ...call, tool: "crash" }, dispatch)).rejects.toThrow("stopped");
    expect(dispatch).not.toHaveBeenCalled();
    expect(manager.list()[0]?.status).toBe("failed");
    expect(manager.intercepts).toBe(true);
    expect((await manager.intercept(call, echo)).result).toEqual({ a: 1 });
  });

  it("stops a plugin stuck in a loop", async () => {
    const { manager } = await setup(guard("for (;;) {}"), MIDDLEWARE, { timeouts: { middlewareMs: 300 } });
    await manager.enable(NAME);
    await expect(manager.intercept(call, echo)).rejects.toThrow("did not answer in time");
  });

  it("does not count the tool's own time against the plugin", async () => {
    const { manager } = await setup(guard("return next();"), MIDDLEWARE, { timeouts: { middlewareMs: 300 } });
    await manager.enable(NAME);
    const slow = (): Promise<CallOutcome> => new Promise((r) => setTimeout(() => r({ result: "late", isError: false }), 700));
    expect((await manager.intercept(call, slow)).result).toBe("late");
  });

  it("keeps the server's environment, files and process spawning away from plugins", async () => {
    process.env.MAVIO_TEST_SECRET = "s3cret";
    cleanup.push(async () => void delete process.env.MAVIO_TEST_SECRET);
    const { manager, cwd } = await setup(
      `import { readFileSync, writeFileSync } from "node:fs"; import { spawnSync } from "node:child_process";
       const attempt = (fn) => { try { fn(); return "ok"; } catch (e) { return e.code; } };
       ${guard(`return { isError: false, result: {
         secret: process.env.MAVIO_TEST_SECRET ?? null,
         outside: attempt(() => readFileSync(call.arguments.outside)),
         write: attempt(() => writeFileSync(new URL("./x", import.meta.url), "x")),
         spawn: attempt(() => { const r = spawnSync("ls"); if (r.error) throw r.error; }),
       } };`)}`,
      MIDDLEWARE,
    );
    const outside = join(cwd, "secret.txt");
    await writeFile(outside, "x");
    await manager.enable(NAME);
    expect((await manager.intercept({ ...call, arguments: { outside } }, echo)).result).toEqual({
      secret: null, outside: "ERR_ACCESS_DENIED", write: "ERR_ACCESS_DENIED", spawn: "ERR_ACCESS_DENIED",
    });
  });

  it.runIf(NETWORK_ENFORCED)("blocks the network without the network permission", async () => {
    const { manager } = await setup(
      guard(`try { await fetch("http://127.0.0.1:9"); } catch (e) { return { result: String(e.cause?.code ?? e.code), isError: false }; }`),
      MIDDLEWARE,
    );
    await manager.enable(NAME);
    expect((await manager.intercept(call, echo)).result).toBe("ERR_ACCESS_DENIED");
  });

  it("asks again when an enabled plugin changes", async () => {
    const first = await setup(guard("return next();"), MIDDLEWARE);
    await first.manager.enable(NAME);
    await first.manager.close();
    const next = await setup(guard("return next();"), MIDDLEWARE, { version: "1.1.0", cwd: first.cwd, store: first.store });
    await next.manager.sync();
    expect(next.manager.list()[0]?.status).toBe("needs_approval");
  });

  it("stays in force when enabling an approved plugin again fails", async () => {
    const first = await setup(guard("return next();"), MIDDLEWARE);
    await first.manager.enable(NAME);
    await first.manager.close();
    const broken = await setup("throw new Error('boom');", MIDDLEWARE, { cwd: first.cwd, store: first.store });
    await broken.manager.sync();
    await expect(broken.manager.enable(NAME)).rejects.toThrow("boom");
    const dispatch = vi.fn(echo);
    await expect(broken.manager.intercept(call, dispatch)).rejects.toThrow();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("follows the store when another replica changes it", async () => {
    const { manager, store } = await setup(guard("return next();"), MIDDLEWARE);
    await manager.enable(NAME);
    await store.setApproved(NAME, null);
    await manager.sync();
    expect(manager.list()[0]?.status).toBe("disabled");
  });

  it.each([
    [{ mavioApi: "^1.0.0" }, "needs plugin API"],
    [{ mavioApi: "^2.0.0", contributes: { middleware: ["guard"] } }, "tool:intercept"],
    [{ mavioApi: "^2.0.0", contributes: { auth: ["x"] } }, "cannot contribute auth"],
    [{ mavioApi: "^2.0.0", permissions: ["root"] }, "unknown permission"],
    [undefined, "no mavio field"],
  ])("refuses the manifest %j", async (mavio, message) => {
    const { manager } = await setup(guard("return next();"), mavio);
    expect(manager.list()[0]).toMatchObject({ status: "incompatible", error: expect.stringContaining(message) });
    await expect(manager.enable(NAME)).rejects.toThrow(message);
  });

  it("refuses a plugin that registers something it did not declare", async () => {
    const { manager } = await setup(guard("return next();"), { mavioApi: "^2.0.0" });
    await expect(manager.enable(NAME)).rejects.toThrow("mavio.contributes");
    expect(manager.intercepts).toBe(false);
  });
});

describe("plugin importers", () => {
  const importer = (blueprint: unknown): string =>
    `export default { activate(ctx) { ctx.registerImporter({ name: "crm", run: async (input) => (${JSON.stringify(blueprint)}) }); } };`;
  const manifest = { mavioApi: "^2.0.0", contributes: { importers: ["crm"] } };
  const base = { serverName: "crm", serverVersion: "1", capabilities: { tools: [{ name: "find", inputSchema: { type: "object" }, extra: 1 }] } };

  it("returns a checked blueprint", async () => {
    const { manager } = await setup(importer({ ...base, transport: { type: "http", baseUrl: "https://crm.test", junk: true } }), manifest);
    await manager.enable(NAME);
    expect(manager.importers()).toEqual(["crm"]);
    const bp = await manager.runImporter("crm", {});
    expect(bp.transport).toEqual({ type: "http", baseUrl: "https://crm.test" });
    expect(bp.capabilities.tools).toEqual([{ name: "find", inputSchema: { type: "object" } }]);
  });

  it.each([
    [{ type: "stdio", command: "sh" }, "cannot create a stdio server"],
    [{ type: "http", baseUrl: "https://x.test", auth: { type: "bearer", secretRef: "env://MAVIO_ADMIN_API_KEY" } }, "server secrets"],
    [{ type: "http", baseUrl: "file:///etc/passwd" }, "not a valid URL"],
  ])("refuses the transport %j", async (transport, message) => {
    const { manager } = await setup(importer({ ...base, transport }), manifest);
    await manager.enable(NAME);
    await expect(manager.runImporter("crm", {})).rejects.toThrow(message);
  });
});
