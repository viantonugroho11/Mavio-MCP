/** Away from the default ports, so a running Mavio is left alone. */
export const PORTS = { api: 4100, console: 3100 };
export const API = `http://localhost:${PORTS.api}`;
export const CONSOLE = `http://localhost:${PORTS.console}`;
/** Only ever valid for the throwaway server that serve.mjs starts. */
export const ADMIN_KEY = "mk_e2e_only";
