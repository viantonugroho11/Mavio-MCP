import type { Command } from "commander";
import kleur from "kleur";
import { startBridge } from "../bridge.js";
import { homeEnvKeys } from "../home.js";

/** The user's shell environment, without Mavio's own settings and secrets. */
export function bridgeEnv(source: NodeJS.ProcessEnv, hidden: ReadonlySet<string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(source).filter(
      (e): e is [string, string] => e[1] !== undefined && !e[0].startsWith("MAVIO_") && !hidden.has(e[0]),
    ),
  );
}

export function registerBridge(program: Command): void {
  program
    .command("bridge")
    .description("Serve a stdio MCP server over Streamable HTTP, without a Mavio server")
    .argument("<command...>", "the server to run, after --: mavio bridge -- npx some-mcp-server")
    .option("-p, --port <port>", "HTTP port", "4100")
    .option("--host <host>", "address to listen on", "127.0.0.1")
    .option("--token <token>", "require this bearer token (or set MAVIO_BRIDGE_TOKEN)")
    .action(async (argv: string[], opts: { port: string; host: string; token?: string }) => {
      const port = Number(opts.port);
      if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`invalid port: ${opts.port}`);
      const bridge = await startBridge({
        command: argv[0]!,
        args: argv.slice(1),
        env: bridgeEnv(process.env, homeEnvKeys),
        host: opts.host,
        port,
        token: opts.token ?? process.env.MAVIO_BRIDGE_TOKEN,
        onStderr: (line) => console.error(kleur.dim(line)),
      });
      console.log(`${kleur.green("ready")}  ${bridge.url}`);
      console.log(kleur.dim(`Each client session starts its own: ${argv.join(" ")}`));
      const stop = (): void => {
        void bridge.close().finally(() => process.exit(0));
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
}
