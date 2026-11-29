import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

// ADR-032: one self-contained file. Workspace packages and third-party
// dependencies are inlined so `npm i -g @mavio/cli` installs nothing else.
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node20",
  outDir: "dist",
  clean: true,
  bundle: true,
  noExternal: [/.*/],
  // Optional native drivers that pg and others probe for at run time.
  external: ["pg-native", "cpu-features", "ssh2"],
  splitting: false,
  sourcemap: false,
  minify: false,
  define: { __MAVIO_VERSION__: JSON.stringify(version) },
  banner: {
    // Bundled CommonJS dependencies still call require(); give ESM one.
    js: 'import { createRequire as __mavioCreateRequire } from "node:module"; const require = __mavioCreateRequire(import.meta.url);',
  },
});
