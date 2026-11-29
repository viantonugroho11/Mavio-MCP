/** Replaced by tsup at build time with the package version (ADR-032). */
declare const __MAVIO_VERSION__: string | undefined;

export const CLI_VERSION: string = typeof __MAVIO_VERSION__ === "string" ? __MAVIO_VERSION__ : "0.0.0-dev";
