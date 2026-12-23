#!/usr/bin/env node
import { Command } from "commander";
import kleur from "kleur";
import { registerInit } from "./commands/init.js";
import { registerImport } from "./commands/import.js";
import { registerServe } from "./commands/serve.js";
import { registerServers } from "./commands/servers.js";
import { registerRbac } from "./commands/rbac.js";
import { registerPlugin } from "./commands/plugin.js";
import { registerUpstream } from "./commands/upstream.js";
import { registerBridge } from "./commands/bridge.js";
import { registerStack } from "./commands/stack.js";
import { loadHomeEnvSync } from "./home.js";
import { CLI_VERSION } from "./version.js";

// Settings and the admin API key written by `mavio up` / `mavio init` (ADR-032).
loadHomeEnvSync();

const program = new Command();

program
  .name("mavio")
  .description("Mavio-MCP developer toolkit")
  .version(CLI_VERSION, "-v, --version");

registerStack(program);
registerInit(program);
registerServe(program);
registerImport(program);
registerServers(program);
registerRbac(program);
registerPlugin(program);
registerUpstream(program);
registerBridge(program);

program.parseAsync(process.argv).catch((err) => {
  console.error(kleur.red("error:"), err instanceof Error ? err.message : err);
  process.exit(1);
});
