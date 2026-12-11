/**
 * ADR-034 upload safety. Pure checks over an archive's entry list, run before
 * anything is written to disk. The extractor passes every entry here first;
 * a single failure rejects the whole bundle.
 */

export interface BundleLimits {
  maxBundleBytes: number;
  maxFiles: number;
  maxEntryBytes: number;
  /** Uncompressed / compressed ratio above which an archive looks like a zip bomb. */
  maxCompressionRatio: number;
}

export const BUNDLE_LIMITS: BundleLimits = {
  maxBundleBytes: 50 * 1024 * 1024,
  maxFiles: 500,
  maxEntryBytes: 20 * 1024 * 1024,
  maxCompressionRatio: 100,
};

export type EntryKind = "file" | "dir" | "symlink" | "hardlink" | "other";

export interface BundleEntry {
  path: string;
  kind: EntryKind;
  size: number;
  /** Compressed size in the archive, when known. */
  compressedSize?: number;
}

export class BundleRejected extends Error {
  constructor(
    readonly code: BundleRejectCode,
    message: string,
  ) {
    super(message);
    this.name = "BundleRejected";
  }
}

export type BundleRejectCode =
  | "PATH_ESCAPES_ROOT"
  | "ABSOLUTE_PATH"
  | "BAD_PATH"
  | "LINK_NOT_ALLOWED"
  | "UNSUPPORTED_ENTRY"
  | "TOO_MANY_FILES"
  | "ENTRY_TOO_LARGE"
  | "BUNDLE_TOO_LARGE"
  | "ZIP_BOMB"
  | "NO_INDEX"
  | "NO_MANIFEST"
  | "BAD_MANIFEST";

/**
 * Normalizes an archive path to a bundle-relative POSIX path, or throws. Rejects
 * absolute paths, drive letters, backslashes, NUL bytes, and any `..` segment.
 */
export function normalizeEntryPath(raw: string): string {
  if (raw.includes("\0")) throw new BundleRejected("BAD_PATH", "path contains NUL");
  if (raw.includes("\\")) throw new BundleRejected("BAD_PATH", `backslash in path: ${raw}`);
  if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) {
    throw new BundleRejected("ABSOLUTE_PATH", `absolute path: ${raw}`);
  }
  const segments = raw.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.some((s) => s === "..")) {
    throw new BundleRejected("PATH_ESCAPES_ROOT", `path escapes bundle root: ${raw}`);
  }
  if (segments.length === 0) throw new BundleRejected("BAD_PATH", "empty path");
  return segments.join("/");
}

/**
 * Validates every entry and the bundle as a whole. Returns the normalized paths
 * of the regular files. Symlinks and hardlinks are refused outright: they can
 * point outside the bundle root even when their own path is clean.
 */
export function checkBundleEntries(
  entries: readonly BundleEntry[],
  limits: BundleLimits = BUNDLE_LIMITS,
): { files: string[]; totalBytes: number } {
  if (entries.length > limits.maxFiles) {
    throw new BundleRejected("TOO_MANY_FILES", `more than ${limits.maxFiles} entries`);
  }
  const files: string[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const entry of entries) {
    const path = normalizeEntryPath(entry.path);
    if (entry.kind === "symlink" || entry.kind === "hardlink") {
      throw new BundleRejected("LINK_NOT_ALLOWED", `link not allowed: ${entry.path}`);
    }
    if (entry.kind === "other") {
      throw new BundleRejected("UNSUPPORTED_ENTRY", `unsupported entry type: ${entry.path}`);
    }
    if (entry.kind === "dir") continue;

    if (entry.size > limits.maxEntryBytes) {
      throw new BundleRejected("ENTRY_TOO_LARGE", `entry too large: ${entry.path}`);
    }
    if (entry.compressedSize !== undefined && entry.compressedSize > 0) {
      if (entry.size / entry.compressedSize > limits.maxCompressionRatio) {
        throw new BundleRejected("ZIP_BOMB", `compression ratio too high: ${entry.path}`);
      }
    }
    if (seen.has(path)) {
      throw new BundleRejected("BAD_PATH", `duplicate path: ${path}`);
    }
    seen.add(path);
    totalBytes += entry.size;
    if (totalBytes > limits.maxBundleBytes) {
      throw new BundleRejected("BUNDLE_TOO_LARGE", "bundle exceeds size limit");
    }
    files.push(path);
  }

  if (!seen.has("index.html")) {
    throw new BundleRejected("NO_INDEX", "bundle must contain index.html at its root");
  }
  return { files, totalBytes };
}
