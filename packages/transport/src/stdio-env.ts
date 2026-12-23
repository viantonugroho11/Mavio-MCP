/**
 * Variables a child process needs to start and find its files. Everything else
 * in the server's environment (admin key, vault keyring, database URL) stays here.
 */
const INHERITED = new Set([
  "HOME", "LANG", "LANGUAGE", "LOGNAME", "PATH", "SHELL", "TERM", "TMPDIR", "TMP", "TEMP", "TZ", "USER",
  "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_DIR", "SSL_CERT_FILE",
  // Windows
  "APPDATA", "COMSPEC", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATHEXT", "PROGRAMDATA", "PROGRAMFILES",
  "SYSTEMDRIVE", "SYSTEMROOT", "USERNAME", "USERPROFILE", "WINDIR",
]);

/**
 * Environment for a stdio MCP server: the safe set above, the names listed in
 * `MAVIO_STDIO_INHERIT_ENV` (comma separated), then the server's own `env`.
 */
export function stdioChildEnv(
  own: Record<string, string> | undefined,
  source: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const extra = new Set(
    (source.MAVIO_STDIO_INHERIT_ENV ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = name.toUpperCase();
    if (INHERITED.has(upper) || upper.startsWith("LC_") || extra.has(name)) out[name] = value;
  }
  return { ...out, ...own };
}
