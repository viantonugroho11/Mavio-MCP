import { readdir, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { MavioError } from "@mavio/core";
import type { CallOutcome, ImporterBlueprint, InterceptedCall, PluginManifest } from "@mavio/sdk";
import { checkBlueprint } from "./blueprint.js";
import { PluginError, PluginHost, type PluginHostOptions } from "./host.js";
import { approvalOf, readManifest } from "./manifest.js";

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

export type PluginStatus = "disabled" | "running" | "failed" | "needs_approval" | "incompatible";

export interface PluginInfo {
  name: string;
  version: string;
  packageDir: string;
  status: PluginStatus;
  error: string | null;
  manifest: Required<PluginManifest> | null;
  activatedAt: Date | null;
}

export interface PluginStateStore {
  /** Approved manifests of enabled plugins, by package name. */
  approved(): Promise<Map<string, string>>;
  setApproved(name: string, manifest: string | null): Promise<void>;
}

export interface PluginManagerOptions {
  store: PluginStateStore;
  cwd?: string;
  scope?: string;
  config?: Record<string, Record<string, unknown>>;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
  timeouts?: PluginHostOptions["timeouts"];
}

interface Plugin extends PluginInfo {
  entry: string;
  readable: string[];
  /** Approved and enabled, whether or not its process is up. */
  active: boolean;
  host: PluginHost | null;
  starting: Promise<PluginHost> | null;
  failures: number;
  retryAt: number;
}

/**
 * Finds plugins in `node_modules/@mavio-plugin`, and runs the ones an
 * administrator enabled. No plugin code runs before that.
 */
export class PluginManager {
  private readonly plugins = new Map<string, Plugin>();
  private readonly log: NonNullable<PluginManagerOptions["log"]>;
  private syncing: Promise<void> = Promise.resolve();

  constructor(private readonly opts: PluginManagerOptions) {
    this.log = opts.log ?? ((level, msg) => console[level](`[plugin] ${msg}`));
  }

  list(): PluginInfo[] {
    return [...this.plugins.values()].map(({ name, version, packageDir, status, error, manifest, activatedAt }) => ({
      name, version, packageDir, status, error, manifest, activatedAt,
    }));
  }

  /** Read the installed plugins' package.json files. */
  async discover(): Promise<PluginInfo[]> {
    const scope = this.opts.scope ?? "@mavio-plugin";
    for (const root of await this.roots()) {
      for (const dirName of await readdir(join(root, scope)).catch(() => [])) {
        const plugin = await inspect(root, join(root, scope, dirName));
        if (plugin && !this.plugins.has(plugin.name)) this.plugins.set(plugin.name, plugin);
      }
    }
    return this.list();
  }

  /** Start and stop plugins to match the store. Never throws for a plugin's own failure. */
  sync(): Promise<void> {
    this.syncing = this.syncing.catch(() => undefined).then(() => this.applyStore());
    return this.syncing;
  }

  async enable(name: string): Promise<PluginInfo> {
    const p = this.find(name);
    if (!p.manifest) throw new MavioError(`plugin ${name} cannot run: ${p.error}`, "PLUGIN_INCOMPATIBLE");
    const wasActive = p.active;
    p.retryAt = 0;
    p.active = true;
    try {
      await this.ensure(p);
    } catch (err) {
      // Still approved from before: its middleware must keep failing calls, not vanish.
      p.active = wasActive;
      throw err;
    }
    await this.opts.store.setApproved(name, approvalOf(p.version, p.manifest));
    return p;
  }

  async disable(name: string): Promise<PluginInfo> {
    const p = this.find(name);
    await this.opts.store.setApproved(name, null);
    await this.halt(p, p.manifest ? "disabled" : "incompatible");
    return p;
  }

  importers(): string[] {
    return [...this.plugins.values()].filter((p) => p.active).flatMap((p) => p.manifest?.contributes.importers ?? []);
  }

  async runImporter(name: string, input: unknown): Promise<ImporterBlueprint> {
    const p = [...this.plugins.values()].find((x) => x.active && x.manifest?.contributes.importers?.includes(name));
    if (!p) throw new MavioError(`no enabled plugin has an importer named ${name}`, "PLUGIN_NOT_FOUND");
    return checkBlueprint(await (await this.ensure(p)).runImporter(name, input));
  }

  get intercepts(): boolean {
    return this.chain().length > 0;
  }

  /**
   * Runs `dispatch` inside every active middleware, in plugin name order. A
   * middleware that is down fails the call: skipping it could skip a check.
   */
  intercept(
    call: InterceptedCall,
    dispatch: (args: Record<string, unknown>) => Promise<CallOutcome>,
  ): Promise<CallOutcome> {
    const chain = this.chain();
    const run = async (i: number, args: Record<string, unknown>): Promise<CallOutcome> => {
      const step = chain[i];
      if (!step) return dispatch(args);
      const host = await this.ensure(step.plugin);
      return host.runMiddleware(step.name, { ...call, arguments: args }, (changed) => run(i + 1, changed ?? args));
    };
    return run(0, call.arguments);
  }

  async close(): Promise<void> {
    await this.syncing.catch(() => undefined);
    await Promise.all([...this.plugins.values()].map((p) => this.halt(p, "disabled")));
  }

  private chain(): Array<{ plugin: Plugin; name: string }> {
    return [...this.plugins.values()]
      .filter((p) => p.active)
      .sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap((plugin) => (plugin.manifest?.contributes.middleware ?? []).map((name) => ({ plugin, name })));
  }

  private find(name: string): Plugin {
    const p = this.plugins.get(name);
    if (!p) throw new MavioError(`plugin ${name} is not installed`, "PLUGIN_NOT_FOUND");
    return p;
  }

  private async applyStore(): Promise<void> {
    const approved = await this.opts.store.approved();
    await Promise.all(
      [...this.plugins.values()].map(async (p) => {
        const given = approved.get(p.name);
        if (!p.manifest) return;
        if (given === undefined) return this.halt(p, "disabled");
        if (given !== approvalOf(p.version, p.manifest)) {
          this.log("warn", `${p.name}@${p.version} changed since it was enabled and is not running; enable it again`);
          return this.halt(p, "needs_approval");
        }
        if (p.host?.running) return;
        p.active = true;
        await this.ensure(p).catch((err: unknown) => this.log("error", (err as Error).message));
      }),
    );
  }

  private async halt(p: Plugin, status: PluginStatus): Promise<void> {
    p.active = false;
    const host = p.host ?? (await p.starting?.catch(() => null)) ?? null;
    p.host = null;
    p.status = status;
    if (status === "disabled") p.error = null;
    if (status === "needs_approval") p.error = "the plugin changed since it was enabled";
    p.activatedAt = null;
    await host?.stop();
  }

  private ensure(p: Plugin): Promise<PluginHost> {
    if (p.host?.running) return Promise.resolve(p.host);
    if (p.starting) return p.starting;
    const wait = p.retryAt - Date.now();
    if (wait > 0) return Promise.reject(new PluginError(`plugin ${p.name} keeps failing; next start in ${Math.ceil(wait / 1_000)} s`));
    p.starting = this.start(p).finally(() => {
      p.starting = null;
    });
    return p.starting;
  }

  private async start(p: Plugin): Promise<PluginHost> {
    const manifest = p.manifest!;
    const host = new PluginHost({
      name: p.name,
      entry: p.entry,
      readable: p.readable,
      network: manifest.permissions.includes("network"),
      config: this.opts.config?.[p.name] ?? {},
      log: (level, msg) => this.log(level, `${p.name}: ${msg}`),
      timeouts: this.opts.timeouts,
      onExit: () => {
        if (p.host !== host) return;
        p.host = null;
        this.failed(p, `plugin ${p.name} stopped unexpectedly`);
      },
    });
    try {
      const got = await host.start();
      if (!sameNames(got.importers, manifest.contributes.importers) || !sameNames(got.middleware, manifest.contributes.middleware)) {
        await host.stop();
        throw new PluginError(`plugin ${p.name} did not register what its package.json lists under mavio.contributes`);
      }
    } catch (err) {
      this.failed(p, (err as Error).message);
      throw err;
    }
    p.host = host;
    p.status = "running";
    p.error = null;
    p.activatedAt = new Date();
    this.log("info", `${p.name}@${p.version} started`);
    return host;
  }

  private failed(p: Plugin, message: string): void {
    // A long healthy run clears earlier failures.
    if (p.activatedAt && Date.now() - p.activatedAt.getTime() > BACKOFF_MAX_MS) p.failures = 0;
    p.failures++;
    p.retryAt = p.failures === 1 ? 0 : Date.now() + Math.min(BACKOFF_BASE_MS * 2 ** (p.failures - 2), BACKOFF_MAX_MS);
    p.status = "failed";
    p.error = message;
    p.activatedAt = null;
  }

  private async roots(): Promise<string[]> {
    const cwd = this.opts.cwd ?? process.cwd();
    const roots = new Set<string>();
    try {
      const core = createRequire(join(cwd, "package.json")).resolve("@mavio/core/package.json");
      const root = resolve(dirname(core), "..", "..");
      if (root.endsWith(`${sep}node_modules`)) roots.add(root);
    } catch {
      // not installed next to the server
    }
    roots.add(join(cwd, "node_modules"));
    return [...roots];
  }
}

async function inspect(root: string, dir: string): Promise<Plugin | null> {
  let pkg: { name?: unknown; version?: unknown; main?: unknown; mavio?: unknown };
  let packageDir: string;
  let modules: string;
  try {
    pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as typeof pkg;
    // Node checks read permission on real paths, and package managers use links.
    packageDir = await realpath(dir);
    modules = await realpath(root);
  } catch {
    return null;
  }
  if (typeof pkg?.name !== "string" || !pkg.name) return null;
  const check = readManifest(pkg.mavio);
  return {
    name: pkg.name,
    version: typeof pkg.version === "string" ? pkg.version : "0.0.0",
    packageDir,
    entry: resolve(packageDir, typeof pkg.main === "string" ? pkg.main : "index.js"),
    readable: [packageDir, modules],
    manifest: check.ok ? check.manifest : null,
    status: check.ok ? "disabled" : "incompatible",
    error: check.ok ? null : check.error,
    activatedAt: null,
    active: false,
    host: null,
    starting: null,
    failures: 0,
    retryAt: 0,
  };
}

function sameNames(a: string[], b: string[] = []): boolean {
  return a.length === b.length && a.every((n) => b.includes(n));
}
