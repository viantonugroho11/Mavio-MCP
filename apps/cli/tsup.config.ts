import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// ADR-032: one self-contained file. Workspace packages and third-party
// dependencies are inlined so `npm i -g mavio-mcp` installs nothing else.
const shared = {
  platform: "node" as const,
  bundle: true,
  noExternal: [/.*/],
  external: ["pg-native", "cpu-features", "ssh2"],
  splitting: false,
  sourcemap: false,
  minify: false,
  define: { __MAVIO_VERSION__: JSON.stringify(version) },
};

export default defineConfig([{
  ...shared,
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  banner: {
    // Bundled CommonJS dependencies still call require(); give ESM one.
    js: 'import { createRequire as __mavioCreateRequire } from "node:module"; const require = __mavioCreateRequire(import.meta.url);',
  },
},
// Node single executable applications only take one CommonJS script
// (ADR-032 binaries). Not part of the npm package.
{
  ...shared,
  entry: { mavio: "src/index.ts" },
  format: ["cjs"],
  target: "node22",
  outDir: "dist-sea",
  clean: true,
  shims: true,
}]);
