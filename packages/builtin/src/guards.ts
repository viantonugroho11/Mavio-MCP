import { BlockList, isIP } from "node:net";
import { realpath } from "node:fs/promises";
import path from "node:path";

export class BuiltinGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuiltinGuardError";
  }
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

/** True for loopback, private, link-local, CGNAT, multicast and reserved addresses. */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1]!, "ipv4");
    return blocked.check(address, "ipv6");
  }
  return blocked.check(address, "ipv4");
}

/** `allowHosts` entries are exact hosts or `*.example.com` (subdomains only). Empty never means "all". */
export function isHostAllowed(host: string, allowHosts: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowHosts.some((entry) => {
    const e = entry.toLowerCase();
    if (e.startsWith("*.")) return h.endsWith(e.slice(1)) && h.length > e.length - 1;
    return h === e;
  });
}

export function assertUrlAllowed(raw: string, allowHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BuiltinGuardError(`not a valid URL: ${raw}`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BuiltinGuardError(`only http and https URLs are allowed, got ${url.protocol}`);
  }
  if (url.username || url.password) throw new BuiltinGuardError("URLs with credentials are not allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isHostAllowed(host, allowHosts)) {
    throw new BuiltinGuardError(`host ${host} is not in allowHosts`);
  }
  if (isIP(host) && isBlockedAddress(host)) {
    throw new BuiltinGuardError(`address ${host} is private or reserved`);
  }
  return url;
}

/**
 * Resolve `relative` inside `root` and refuse anything that leaves it,
 * including through symlinks. The file itself may not exist yet.
 */
export async function resolveInsideRoot(root: string, relative: string): Promise<string> {
  if (relative.includes("\0")) throw new BuiltinGuardError("path contains a NUL byte");
  if (path.isAbsolute(relative)) throw new BuiltinGuardError("path must be relative to the files root");
  const realRoot = await realpath(root);
  const target = path.resolve(realRoot, relative);
  if (!isInside(realRoot, target)) throw new BuiltinGuardError("path leaves the files root");

  let existing = target;
  const rest: string[] = [];
  for (;;) {
    try {
      const real = await realpath(existing);
      const resolved = path.join(real, ...rest);
      if (!isInside(realRoot, resolved)) throw new BuiltinGuardError("path leaves the files root through a link");
      return resolved;
    } catch (err) {
      if (err instanceof BuiltinGuardError) throw err;
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      rest.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}
