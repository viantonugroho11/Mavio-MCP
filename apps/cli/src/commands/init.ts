import { access, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Command } from "commander";
import kleur from "kleur";
import { CONFIG_TEMPLATE, ensureHome, paths } from "../home.js";

export function registerInit(program: Command): void {
  program
    .command("init")
    .description("Create ~/.mavio with a config and generated secrets, without starting anything")
    .option("--here", "write mavio.config.yaml to the current directory instead")
    .option("-f, --force", "with --here: overwrite an existing file", false)
    .action(async (opts: { here?: boolean; force: boolean }) => {
      if (opts.here) {
        const path = resolve(process.cwd(), "mavio.config.yaml");
        if (!opts.force) {
          try {
            await access(path);
            console.error(kleur.yellow("mavio.config.yaml already exists. Use --force to overwrite."));
            process.exit(1);
          } catch {
            // does not exist
          }
        }
        await writeFile(path, CONFIG_TEMPLATE, "utf8");
        console.log(kleur.green("✓"), `wrote ${path}`);
        return;
      }

      const { createdEnv, createdConfig } = await ensureHome();
      console.log(kleur.green("✓"), `${createdConfig ? "created" : "kept"} ${paths.config()}`);
      console.log(kleur.green("✓"), `${createdEnv ? "generated secrets in" : "kept"} ${paths.env()}`);
      console.log(`\nNext: ${kleur.cyan("mavio up")}`);
    });
}
