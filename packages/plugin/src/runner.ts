/**
 * Entry point of a plugin process (ADR-008). It loads one plugin and serves the
 * requests in protocol.ts. Imports types only, so it can run from source.
 */
import { pathToFileURL } from "node:url";
import type { CallOutcome, Importer, Middleware, PluginContext, PluginLogger, PluginModule } from "@mavio/sdk";
import type { FromPlugin, ToPlugin } from "./protocol.js";

const importers = new Map<string, Importer>();
const middleware = new Map<string, Middleware>();
const waiting = new Map<number, { resolve: (o: CallOutcome) => void; reject: (e: Error) => void }>();
let plugin: PluginModule | undefined;

const send = (msg: FromPlugin): void => {
  process.send?.(msg);
};
const text = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function activate(msg: Extract<ToPlugin, { t: "activate" }>): Promise<void> {
  const mod = (await import(pathToFileURL(msg.entry).href)) as { mavioPlugin?: PluginModule; default?: PluginModule };
  plugin = mod.mavioPlugin ?? mod.default;
  if (typeof plugin?.activate !== "function") throw new Error("the entry file exports no mavioPlugin with activate()");
  const log = (level: "info" | "warn" | "error") => (m: string) => send({ t: "log", level, msg: String(m) });
  const logger: PluginLogger = { info: log("info"), warn: log("warn"), error: log("error") };
  const ctx: PluginContext = {
    mavioApi: msg.mavioApi,
    log: logger,
    config: msg.config,
    registerImporter: (importer) => void importers.set(importer.name, importer),
    registerMiddleware: (name, mw) => void middleware.set(name, mw),
  };
  await plugin.activate(ctx);
  send({ t: "ready", importers: [...importers.keys()], middleware: [...middleware.keys()] });
}

async function intercept(msg: Extract<ToPlugin, { t: "middleware" }>): Promise<CallOutcome> {
  const run = middleware.get(msg.name);
  if (!run) throw new Error(`no middleware ${msg.name}`);
  try {
    return await run(msg.call, (args) => {
      if (waiting.has(msg.id)) return Promise.reject(new Error("next() was already called"));
      return new Promise<CallOutcome>((resolve, reject) => {
        waiting.set(msg.id, { resolve, reject });
        send({ t: "next", id: msg.id, args });
      });
    });
  } finally {
    waiting.delete(msg.id);
  }
}

function reply(id: number, work: Promise<unknown>): void {
  work.then(
    (value) => send({ t: "result", id, value }),
    (err: unknown) => send({ t: "error", id, error: text(err) }),
  );
}

process.on("message", (msg: ToPlugin) => {
  switch (msg.t) {
    case "activate":
      activate(msg).catch((err: unknown) => send({ t: "failed", error: text(err) }));
      break;
    case "importer": {
      const importer = importers.get(msg.name);
      reply(msg.id, importer ? (async () => importer.run(msg.input))() : Promise.reject(new Error(`no importer ${msg.name}`)));
      break;
    }
    case "middleware":
      reply(msg.id, intercept(msg));
      break;
    case "next":
      waiting.get(msg.id)?.resolve(msg.outcome);
      break;
    case "next-failed":
      waiting.get(msg.id)?.reject(new Error(msg.error));
      break;
    case "deactivate":
      void (async () => plugin?.deactivate?.())()
        .catch(() => undefined)
        .finally(() => process.exit(0));
  }
});
// The server is gone.
process.on("disconnect", () => process.exit(0));
